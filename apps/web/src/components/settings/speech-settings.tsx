'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type SpeechStatus, speechTelegramSchema } from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ErrorState,
  Label,
  LoadingState,
  SectionRule,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@exocortex/ui';

import { SpeechConsentDialog, SpeechTermsText } from '@/components/ai/speech-consent-dialog';
import {
  useRevokeSpeechConsent,
  useSpeechStatus,
  useSpeechVoices,
  useUpdateSpeech,
} from '@/lib/api/speech-queries';
import { useFormatter } from '@/lib/formatter';

const DEFAULT_VOICE = 'default';

/**
 * Reading answers out for this account (issue #436, ADR-143): where the text
 * goes, the consent, the voice, and when Telegram answers with a voice
 * message as well. Without a key that pays, it says how to get one.
 */
export function SpeechSettingsSection() {
  const t = useTranslations('settings.chat.speech');
  const status = useSpeechStatus();
  return (
    <section
      id="vorlesen"
      className="flex flex-col gap-4"
      aria-labelledby="chat-speech-heading"
      data-testid="speech-settings"
    >
      <SectionRule as="h2" id="chat-speech-heading">
        {t('heading')}
      </SectionRule>
      {status.isPending ? (
        <LoadingState label={t('loading')} variant="skeleton" rows={1} />
      ) : status.isError ? (
        <ErrorState title={t('loadError')} onRetry={() => void status.refetch()} />
      ) : !status.data.allowed ? (
        <Hint>{t('offHere')}</Hint>
      ) : status.data.blockedBy === 'provider_not_allowed' ? (
        <Hint>{t('providerNotAllowed')}</Hint>
      ) : status.data.blockedBy === 'connection_refused' ? (
        <Hint>{t('connectionRefused')}</Hint>
      ) : status.data.blockedBy === 'own_key_required' ? (
        <Hint>{t('ownKeyRequired')}</Hint>
      ) : status.data.terms === null ? (
        <Hint>{t('noKey')}</Hint>
      ) : (
        <SpeechChoices status={status.data} terms={status.data.terms} />
      )}
    </section>
  );
}

function Hint({ children }: { children: React.ReactNode }) {
  return <p className="max-w-measure text-sm text-muted-foreground">{children}</p>;
}

function SpeechChoices({
  status,
  terms,
}: {
  status: SpeechStatus;
  terms: NonNullable<SpeechStatus['terms']>;
}) {
  const t = useTranslations('settings.chat.speech');
  const format = useFormatter();
  const revoke = useRevokeSpeechConsent();
  const [asking, setAsking] = React.useState(false);
  return (
    <div className="flex flex-col gap-4">
      <Hint>{t('intro')}</Hint>
      <SpeechTermsText terms={terms} />
      <div className="flex flex-wrap items-center gap-3" data-testid="speech-consent-state">
        {status.consent === null ? (
          <Badge variant="outline">{t('noConsent')}</Badge>
        ) : status.consentCurrent ? (
          <Badge variant="secondary">
            {t('consentSince', {
              date: format.dateTime(new Date(status.consent.grantedAt), { dateStyle: 'medium' }),
            })}
          </Badge>
        ) : (
          <Badge variant="outline">{t('consentOutdated', { model: status.consent.model })}</Badge>
        )}
        {status.consentCurrent ? (
          <Button
            variant="outline"
            size="sm"
            data-testid="speech-consent-revoke"
            disabled={revoke.isPending}
            onClick={() => revoke.mutate()}
          >
            {t('revoke')}
          </Button>
        ) : (
          <Button size="sm" data-testid="speech-consent-open" onClick={() => setAsking(true)}>
            {t('grant')}
          </Button>
        )}
      </div>
      {revoke.isError ? <Failure error={revoke.error} /> : null}
      {status.consentCurrent ? <VoiceAndTelegram status={status} /> : null}
      <SpeechConsentDialog open={asking} terms={terms} onOpenChange={setAsking} />
    </div>
  );
}

function Failure({ error }: { error: Error }) {
  return (
    <Alert variant="destructive">
      <AlertDescription>{error.message}</AlertDescription>
    </Alert>
  );
}

function VoiceAndTelegram({ status }: { status: SpeechStatus }) {
  const t = useTranslations('settings.chat.speech');
  const voices = useSpeechVoices(true);
  const update = useUpdateSpeech();
  const chosen = status.voice;
  const defaultLabel = t('voiceDefault', { name: status.defaultVoice.name });
  const list = voices.data?.voices ?? [];
  return (
    <>
      <div className="flex flex-col gap-2">
        <Label htmlFor="speech-voice">{t('voiceLabel')}</Label>
        <Select
          value={chosen?.id ?? DEFAULT_VOICE}
          disabled={voices.isPending || update.isPending}
          onValueChange={(value) => {
            if (typeof value !== 'string') return;
            update.mutate({ voiceId: value === DEFAULT_VOICE ? null : value });
          }}
        >
          <SelectTrigger id="speech-voice" className="w-full sm:w-72" data-testid="speech-voice">
            <SelectValue>{() => chosen?.name ?? defaultLabel}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={DEFAULT_VOICE}>{defaultLabel}</SelectItem>
            {list.map((voice) => (
              <SelectItem key={voice.id} value={voice.id}>
                {voice.language === null ? voice.name : `${voice.name} (${voice.language})`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {voices.isError ? <Failure error={voices.error} /> : null}
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="speech-telegram">{t('telegramLabel')}</Label>
        <Select
          value={status.telegram}
          disabled={update.isPending}
          onValueChange={(value) => {
            const parsed = speechTelegramSchema.safeParse(value);
            if (parsed.success) update.mutate({ telegram: parsed.data });
          }}
        >
          <SelectTrigger
            id="speech-telegram"
            className="w-full sm:w-72"
            data-testid="speech-telegram"
          >
            <SelectValue>{() => t(`telegram.${status.telegram}`)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {speechTelegramSchema.options.map((option) => (
              <SelectItem key={option} value={option}>
                {t(`telegram.${option}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="max-w-measure text-xs text-muted-foreground">{t('telegramHint')}</p>
      </div>
      {update.isError ? <Failure error={update.error} /> : null}
    </>
  );
}
