'use client';

import { useTranslations } from 'next-intl';

import {
  AI_CONNECTION_PROVIDERS,
  type AiConnection,
  type AiConnectionProvider,
  type AiPrivacyResponse,
  type AiUsageCost,
  type MyAiUsageConnectionRow,
  type MyAiUsageResponse,
  type ProviderDataProcessing,
} from '@exocortex/contracts';
import { Alert, AlertDescription, Button, Checkbox, Label } from '@exocortex/ui';

import { useSetAiPrivacy } from '@/lib/api/ai-connection-queries';
import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';
import { useFormatter } from '@/lib/formatter';

/**
 * What one's own connections spent, what their providers say about the data,
 * and which providers may see one's work (issue #406, stage 4, ADR-129): the
 * parts of the "KI-Anbieter" group beside the connections themselves. Every
 * figure and choice here is the person's alone.
 */

const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  openrouter: 'OpenRouter',
  synthetic: 'Synthetic',
  cline: 'Cline',
  elevenlabs: 'ElevenLabs',
};

export function providerName(provider: string): string {
  return PROVIDER_NAMES[provider] ?? provider;
}

export function errorText(error: unknown): string | null {
  if (error === null || error === undefined) return null;
  return messageForCode(error instanceof ApiError ? error.code : undefined);
}

export function dataProcessingOf(
  privacy: AiPrivacyResponse | undefined,
  provider: string,
): ProviderDataProcessing | null {
  return privacy?.providers.find((entry) => entry.provider === provider)?.dataProcessing ?? null;
}

/** Reported and estimated cost together, the estimate named (as the admin report does). */
function useCostText(): (cost: AiUsageCost) => string {
  const t = useTranslations('account.aiProviders');
  const format = useFormatter();
  return (cost) => {
    const usd = (micro: number) =>
      format.number(micro / 1_000_000, {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: 4,
      });
    const total = usd(cost.measuredMicroUsd + cost.estimatedMicroUsd);
    return cost.estimatedMicroUsd > 0
      ? `${total} (${t('usage.estimated', { cost: usd(cost.estimatedMicroUsd) })})`
      : total;
  };
}

/** What one connection paid for in the last 30 days, counted by the API. */
export function UsageLine({
  usage,
  loaded,
}: {
  usage: MyAiUsageConnectionRow | undefined;
  loaded: boolean;
}) {
  const t = useTranslations('account.aiProviders');
  const format = useFormatter();
  const costText = useCostText();
  if (!loaded) return null;
  return (
    <p className="text-xs text-muted-foreground" data-testid="ai-connection-usage">
      {usage === undefined
        ? t('usage.none')
        : t('usage.line', {
            runs: usage.runs,
            tokens: format.number(usage.tokens.input + usage.tokens.output),
            cost: costText(usage.cost),
          })}
    </p>
  );
}

/**
 * The person's runs that a workspace or the deployment paid for, and lines of
 * own connections deleted since: sums without a connection's name.
 */
export function UsageElsewhere({
  usage,
  connections,
}: {
  usage: MyAiUsageResponse;
  connections: readonly AiConnection[];
}) {
  const t = useTranslations('account.aiProviders');
  const costText = useCostText();
  const known = new Set(connections.map((connection) => connection.id));
  const deleted = usage.byConnection.filter((row) => !known.has(row.connectionId));
  if (usage.others.length === 0 && deleted.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-1 text-xs text-muted-foreground"
      data-testid="ai-usage-others"
    >
      <span className="font-medium">{t('usage.othersTitle')}</span>
      <ul className="flex flex-col gap-0.5">
        {usage.others.map((row) => (
          <li key={row.scope ?? 'unknown'}>
            {t(`usage.others.${row.scope ?? 'unknown'}`, {
              runs: row.runs,
              cost: costText(row.cost),
            })}
          </li>
        ))}
        {deleted.map((row) => (
          <li key={row.connectionId}>
            {t('usage.deleted', { runs: row.runs, cost: costText(row.cost) })}
          </li>
        ))}
      </ul>
      <span>{t('usage.private')}</span>
    </div>
  );
}

/**
 * What the provider says it does with the data, read in its own terms on the
 * day named (issue #406, stage 4). Facts for a decision, never legal advice;
 * what nobody read yet says so instead of guessing.
 */
export function DataProcessingInfo({ info }: { info: ProviderDataProcessing | null }) {
  const t = useTranslations('account.aiProviders.dataProcessing');
  const format = useFormatter();
  if (info === null) return null;
  const recorded =
    info.processingCountry !== null || info.promptRetention !== null || info.training !== null;
  return (
    <details className="text-xs text-muted-foreground" data-testid="ai-connection-data-processing">
      <summary className="cursor-pointer select-none">{t('title')}</summary>
      <div className="mt-1 flex flex-col gap-0.5 pl-3">
        {recorded ? (
          <>
            <span>
              {info.processingCountry === null
                ? t('countryUnknown')
                : t('country', { country: info.processingCountry })}
            </span>
            <span>{t(`retention.${info.promptRetention ?? 'unknown'}`)}</span>
            <span>{t(`training.${info.training ?? 'unknown'}`)}</span>
          </>
        ) : (
          <span>{t('notRead')}</span>
        )}
        {info.readOn === null ? null : (
          <span>
            {t('readOn', {
              date: format.dateTime(new Date(`${info.readOn}T12:00:00Z`), {
                day: 'numeric',
                month: 'numeric',
                year: 'numeric',
              }),
            })}
          </span>
        )}
        <span>{t('disclaimer')}</span>
      </div>
    </details>
  );
}

function isConnectionProvider(value: string): value is AiConnectionProvider {
  return (AI_CONNECTION_PROVIDERS as readonly string[]).includes(value);
}

/**
 * Which providers may see what the person asks for (issue #406, stage 4).
 * Nothing ticked off means every provider, as before; at least one stays
 * allowed, because an empty list would read as "all". Saved on each change.
 */
export function PrivacySection({ privacy }: { privacy: AiPrivacyResponse }) {
  const t = useTranslations('account.aiProviders.privacy');
  const save = useSetAiPrivacy();
  const allowed = new Set<string>(privacy.allowedProviders ?? AI_CONNECTION_PROVIDERS);
  const toggle = (provider: AiConnectionProvider, checked: boolean): void => {
    const next = AI_CONNECTION_PROVIDERS.filter((entry) =>
      entry === provider ? checked : allowed.has(entry),
    );
    if (next.length === 0) return;
    save.mutate({
      allowedProviders: next.length === AI_CONNECTION_PROVIDERS.length ? null : next,
    });
  };
  return (
    <section
      className="flex flex-col gap-3"
      aria-labelledby="ai-privacy-heading"
      data-testid="ai-privacy"
    >
      <div>
        <h2 id="ai-privacy-heading" className="text-sm font-semibold">
          {t('title')}
        </h2>
        <p className="mt-1 max-w-measure text-sm text-muted-foreground">{t('intro')}</p>
      </div>
      <div className="flex flex-col gap-1">
        {privacy.providers
          .map((entry) => entry.provider)
          .filter(isConnectionProvider)
          .map((provider) => {
            const inputId = `ai-privacy-${provider}`;
            const checked = allowed.has(provider);
            const lastOne = checked && allowed.size === 1;
            return (
              <div key={provider} className="flex items-center gap-3 rounded-md px-2 py-1.5">
                <Checkbox
                  id={inputId}
                  checked={checked}
                  disabled={save.isPending || lastOne}
                  onCheckedChange={(next) => toggle(provider, next)}
                  data-testid="ai-privacy-provider"
                  data-provider={provider}
                />
                <Label htmlFor={inputId} className="font-normal">
                  {providerName(provider)}
                </Label>
              </div>
            );
          })}
      </div>
      <p className="max-w-measure text-xs text-muted-foreground">
        {privacy.allowedProviders === null ? t('all') : t('lastOne')}
      </p>
      {privacy.allowedProviders === null ? null : (
        <div>
          <Button
            variant="outline"
            size="sm"
            disabled={save.isPending}
            onClick={() => save.mutate({ allowedProviders: null })}
            data-testid="ai-privacy-reset"
          >
            {t('reset')}
          </Button>
        </div>
      )}
      <p className="max-w-measure text-xs text-muted-foreground">{t('workspaceHint')}</p>
      {save.error === null ? null : (
        <Alert variant="destructive">
          <AlertDescription>{errorText(save.error)}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}
