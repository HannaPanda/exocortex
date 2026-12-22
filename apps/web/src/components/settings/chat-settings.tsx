'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type AiModel,
  type AiModelListResponse,
  CHAT_SCROLL_MODES,
  type ChatScrollMode,
  groupAiModelsByVendor,
} from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  ErrorState,
  Label,
  LoadingState,
  SectionRule,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@exocortex/ui';

import {
  type NotificationAccess,
  notificationAccess,
  requestNotificationPermission,
} from '@/components/ai/run-end-notification';
import { useAiModels } from '@/lib/api/ai-queries';
import {
  useChatDoneNotificationPreference,
  useChatModelsPreference,
  useChatScrollPreference,
  useUserPreferences,
} from '@/lib/api/preferences-queries';

import { SpeechSettingsSection } from './speech-settings';
import { VoiceSettingsSection } from './voice-settings';

function isChatScrollMode(value: unknown): value is ChatScrollMode {
  return typeof value === 'string' && (CHAT_SCROLL_MODES as readonly string[]).includes(value);
}

/**
 * How the AI chat behaves for this account (issue #282): whether the
 * transcript follows an answer while it arrives or stays at its start, and
 * which models its model menu offers (issue #271).
 *
 * A select like the language page beside it, with the chosen mode explained
 * underneath, because the two names only say what happens once one has seen
 * both. The same choice sits in the chat panel's menu and in the palette.
 */
export function ChatSettings() {
  const t = useTranslations('settings.chat');
  const query = useUserPreferences();
  const preference = useChatScrollPreference();
  const [failed, setFailed] = React.useState(false);

  const change = (value: string | null) => {
    if (!isChatScrollMode(value)) return;
    setFailed(false);
    preference.change(value, { onError: () => setFailed(true) });
  };

  const labelOf = (mode: ChatScrollMode) => (mode === 'follow' ? t('follow') : t('answerStart'));

  return (
    <div className="flex flex-col gap-6">
      {failed ? (
        <Alert variant="destructive">
          <AlertDescription>{t('saveFailed')}</AlertDescription>
        </Alert>
      ) : null}

      {query.isPending ? (
        <LoadingState label={t('loading')} variant="skeleton" rows={1} />
      ) : query.isError ? (
        <ErrorState title={t('loadError')} onRetry={() => void query.refetch()} />
      ) : (
        <div className="flex flex-col gap-2">
          <Label htmlFor="chat-scroll">{t('scrollLegend')}</Label>
          <Select value={preference.mode} onValueChange={change}>
            <SelectTrigger id="chat-scroll" className="w-full sm:w-72" data-testid="chat-scroll">
              <SelectValue>{() => labelOf(preference.mode)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {CHAT_SCROLL_MODES.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {labelOf(mode)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="max-w-measure text-xs text-muted-foreground">
            {preference.mode === 'follow' ? t('followHint') : t('answerStartHint')}
          </p>
        </div>
      )}
      {query.isPending || query.isError ? null : <ChatDoneSection onFailed={setFailed} />}
      {query.isPending || query.isError ? null : <ChatModelsSection onFailed={setFailed} />}
      <VoiceSettingsSection />
      <SpeechSettingsSection />
    </div>
  );
}

const subscribeNever = (): (() => void) => () => undefined;

/**
 * The browser notification for a finished answer (issue #320): the account's
 * wish as a switch, and beside it what this browser allows. The permission is
 * asked for only here and in the palette, on a click, never when a page loads.
 */
function ChatDoneSection({ onFailed }: { onFailed: (failed: boolean) => void }) {
  const t = useTranslations('settings.chat');
  const preference = useChatDoneNotificationPreference();
  // Read from the browser while rendering; the server has none to ask.
  const current = React.useSyncExternalStore(subscribeNever, notificationAccess, () => null);
  const [answered, setAnswered] = React.useState<NotificationAccess | null>(null);
  const access = answered ?? current;

  const ask = async () => setAnswered(await requestNotificationPermission());
  const change = (enabled: boolean) => {
    onFailed(false);
    preference.change(enabled, { onError: () => onFailed(true) });
    // Switching it on is the deliberate act a browser wants to see.
    if (enabled && access === 'default') void ask();
  };

  return (
    <section className="flex flex-col gap-4" aria-labelledby="chat-done-heading">
      <SectionRule as="h2" id="chat-done-heading">
        {t('doneHeading')}
      </SectionRule>
      <div className="flex items-start gap-3">
        <Switch
          id="chat-done-notification"
          checked={preference.enabled}
          onCheckedChange={change}
          aria-describedby="chat-done-notification-hint"
          data-testid="chat-done-notification-setting"
          className="mt-0.5"
        />
        <div className="flex flex-col gap-1">
          <Label htmlFor="chat-done-notification">{t('doneLabel')}</Label>
          <p
            id="chat-done-notification-hint"
            className="max-w-measure text-xs text-muted-foreground"
          >
            {t('doneHint')}
          </p>
        </div>
      </div>
      {preference.enabled && access !== null ? (
        <div className="flex flex-wrap items-center gap-3" data-testid="chat-done-access">
          <p className="max-w-measure text-sm" aria-live="polite">
            {access === 'granted'
              ? t('doneGranted')
              : access === 'denied'
                ? t('doneDenied')
                : access === 'unsupported'
                  ? t('doneUnsupported')
                  : t('doneAsk')}
          </p>
          {access === 'default' ? (
            <Button
              variant="outline"
              size="sm"
              data-testid="chat-done-allow"
              onClick={() => void ask()}
            >
              {t('doneAllow')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/**
 * Which models the chat's model menu offers (issue #271): one box per model
 * of the registry, grouped by vendor like the menu itself. Nothing ticked is
 * no choice and the menu shows every model; the default is marked because the
 * menu keeps it whatever is ticked. A tick is saved at once, like every other
 * choice in this dialog.
 */
function ChatModelsSection({ onFailed }: { onFailed: (failed: boolean) => void }) {
  const t = useTranslations('settings.chat');
  const registry = useAiModels();
  const preference = useChatModelsPreference();

  const offered = registry.data?.models ?? [];
  // A slug an admin has removed since is dropped with the next tick rather
  // than sent back, because the API only takes models it offers.
  const chosen = new Set(
    preference.slugs.filter((slug) => offered.some((model) => model.slug === slug)),
  );

  const toggle = (slug: string, checked: boolean) => {
    const next = new Set(chosen);
    if (checked) next.add(slug);
    else next.delete(slug);
    onFailed(false);
    preference.change(
      offered.map((model) => model.slug).filter((candidate) => next.has(candidate)),
      { onError: () => onFailed(true) },
    );
  };

  return (
    <section className="flex flex-col gap-4" aria-labelledby="chat-models-heading">
      <div className="flex flex-col gap-1">
        <SectionRule as="h2" id="chat-models-heading">
          {t('modelsHeading')}
        </SectionRule>
        <p className="max-w-measure text-sm text-muted-foreground">{t('modelsIntro')}</p>
      </div>
      {registry.isPending ? (
        <LoadingState label={t('loading')} variant="skeleton" rows={3} />
      ) : registry.isError ? (
        <ErrorState title={t('modelsLoadError')} onRetry={() => void registry.refetch()} />
      ) : offered.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('modelsEmpty')}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm" data-testid="chat-models-summary" aria-live="polite">
              {chosen.size === 0
                ? t('modelsAll', { count: offered.length })
                : t('modelsChosen', { count: chosen.size, total: offered.length })}
            </p>
            {chosen.size > 0 ? (
              <Button
                variant="outline"
                size="sm"
                data-testid="chat-models-reset"
                onClick={() => {
                  onFailed(false);
                  preference.change([], { onError: () => onFailed(true) });
                }}
              >
                {t('modelsReset')}
              </Button>
            ) : null}
          </div>
          <ChatModelList
            registry={registry.data}
            chosen={chosen}
            defaultLabel={t('modelsDefault')}
            onToggle={toggle}
          />
        </>
      )}
    </section>
  );
}

function ChatModelList({
  registry,
  chosen,
  defaultLabel,
  onToggle,
}: {
  registry: AiModelListResponse;
  chosen: ReadonlySet<string>;
  defaultLabel: string;
  onToggle: (slug: string, checked: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-4" data-testid="chat-models">
      {groupAiModelsByVendor(registry.models).map((group) => (
        <fieldset key={group.vendor} className="flex flex-col gap-1">
          <legend className="mb-1 text-xs font-medium text-muted-foreground">{group.label}</legend>
          {group.models.map((model: AiModel) => {
            const inputId = `chat-model-${model.slug}`;
            return (
              <div key={model.slug} className="flex items-start gap-3 rounded-md px-2 py-1.5">
                <Checkbox
                  id={inputId}
                  className="mt-0.5"
                  checked={chosen.has(model.slug)}
                  onCheckedChange={(checked) => onToggle(model.slug, checked)}
                  data-testid="chat-model-option"
                  data-slug={model.slug}
                />
                <Label
                  htmlFor={inputId}
                  className="flex min-w-0 flex-1 flex-col gap-0.5 font-normal"
                >
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span>{model.displayName}</span>
                    {model.slug === registry.defaultModelSlug ? (
                      <Badge variant="muted">{defaultLabel}</Badge>
                    ) : null}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">{model.slug}</span>
                </Label>
              </div>
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}
