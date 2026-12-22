'use client';

import { ArrowDownIcon, ArrowUpIcon, KeyRoundIcon, XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type AiConnection,
  type AiConnectionTestResponse,
  type MyAiUsageConnectionRow,
  type ProviderDataProcessing,
  SPEECH_PROVIDER,
  USER_CONNECTION_PROVIDERS,
  type UserConnectionProvider,
} from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  EmptyState,
  Input,
  Label,
  LoadingState,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
} from '@exocortex/ui';

import { useDestructiveConfirmDialog } from '@/components/editor/destructive-confirm';
import {
  useAiConnections,
  useAiPrivacy,
  useCreateAiConnection,
  useDeleteAiConnection,
  useMyAiUsage,
  useSetAiConnectionRoute,
  useTestAiConnectionKey,
  useTestStoredAiConnection,
  useUpdateAiConnection,
} from '@/lib/api/ai-connection-queries';
import { useFormatter } from '@/lib/formatter';

import {
  DataProcessingInfo,
  dataProcessingOf,
  errorText,
  PrivacySection,
  providerName,
  UsageElsewhere,
  UsageLine,
} from './ai-provider-usage';

function isUserConnectionProvider(value: unknown): value is UserConnectionProvider {
  return (
    typeof value === 'string' && (USER_CONNECTION_PROVIDERS as readonly string[]).includes(value)
  );
}

/** The shortest key the API takes; the buttons wait until one could be valid. */
const MIN_SECRET_LENGTH = 8;

/**
 * One's own AI provider connections (issue #406, stage 2, ADR-129): the
 * "KI-Anbieter" group of the settings dialog.
 *
 * The key field only ever writes. A stored key never comes back, so there is
 * nothing to prefill; what the group can say about it is its provider, its
 * last four characters and whether it has paid for anything yet. The order
 * below the list is the person's own fallback rule for the chat: their
 * connections only, never the workspace's or the deployment's key.
 */
export function AiProviderSettings() {
  const t = useTranslations('account.aiProviders');
  const query = useAiConnections();
  // Issue #406, stage 4: what each connection spent and what its provider
  // says about the data. Both are the person's alone; neither blocks the list.
  const privacy = useAiPrivacy();
  const usage = useMyAiUsage();

  if (query.isPending || query.data === undefined) {
    return <LoadingState label={t('loading')} variant="skeleton" rows={2} />;
  }
  const { connections, routes, available } = query.data;
  // One that only speaks answers no chat (ADR-143).
  const chatConnections = connections.filter(({ provider }) => provider !== SPEECH_PROVIDER);
  const chatRoute = routes.find((route) => route.purpose === 'chat')?.connectionIds ?? [];

  return (
    <div className="flex flex-col gap-6" data-testid="ai-provider-settings">
      {available ? null : (
        <Alert data-testid="ai-providers-unavailable">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      )}
      <section className="flex flex-col gap-3" aria-labelledby="ai-connections-heading">
        <h2 id="ai-connections-heading" className="text-sm font-semibold">
          {t('title')}
        </h2>
        {connections.length === 0 ? (
          <EmptyState
            icon={KeyRoundIcon}
            title={t('emptyTitle')}
            description={t('emptyDescription')}
            className="rounded-lg border border-dashed border-border"
          />
        ) : (
          <ul className="flex flex-col gap-3">
            {connections.map((connection) => (
              <ConnectionRow
                key={connection.id}
                connection={connection}
                usage={usage.data?.byConnection.find((row) => row.connectionId === connection.id)}
                usageLoaded={usage.data !== undefined}
                dataProcessing={dataProcessingOf(privacy.data, connection.provider)}
              />
            ))}
          </ul>
        )}
        {usage.data === undefined ? null : (
          <UsageElsewhere usage={usage.data} connections={connections} />
        )}
      </section>
      {chatConnections.length === 0 ? null : (
        <>
          <Separator />
          <ChatOrder connections={chatConnections} route={chatRoute} />
        </>
      )}
      <Separator />
      {privacy.data === undefined ? null : <PrivacySection privacy={privacy.data} />}
      <Separator />
      <AddConnectionForm disabled={!available} />
    </div>
  );
}

function TestResult({ result }: { result: AiConnectionTestResponse }) {
  const t = useTranslations('account.aiProviders');
  const format = useFormatter();
  if (!result.ok) {
    return (
      <p className="text-xs text-destructive" data-testid="ai-connection-test-result">
        {t(`problems.${result.problem ?? 'unreachable'}`)}
      </p>
    );
  }
  const quota = result.quota;
  const unit = quota?.unit === 'usd' ? t('quota.usd') : t('quota.requests');
  const parts =
    quota === null
      ? []
      : [
          quota.limit === null ? null : t('quota.limit', { value: quota.limit, unit }),
          quota.used === null ? null : t('quota.used', { value: quota.used, unit }),
          quota.remaining === null ? null : t('quota.remaining', { value: quota.remaining, unit }),
          quota.renewsAt === null
            ? null
            : t('quota.renewsAt', {
                date: format.dateTime(new Date(quota.renewsAt), {
                  day: 'numeric',
                  month: 'numeric',
                  year: 'numeric',
                }),
              }),
        ].filter((part) => part !== null);
  return (
    <div className="flex flex-col gap-0.5" data-testid="ai-connection-test-result">
      <p className="text-xs text-success">
        {parts.length === 0 ? t('testOk') : `${t('testOk')} ${parts.join(' · ')}`}
      </p>
      {/* Synthetic's counts are shown as it names them; what they count is unmeasured, issue #405. */}
      {quota?.unit === 'requests' ? (
        <p className="text-xs text-muted-foreground">{t('quota.unmeasured')}</p>
      ) : null}
    </div>
  );
}

function ConnectionRow({
  connection,
  usage,
  usageLoaded,
  dataProcessing,
}: {
  connection: AiConnection;
  usage: MyAiUsageConnectionRow | undefined;
  usageLoaded: boolean;
  dataProcessing: ProviderDataProcessing | null;
}) {
  const t = useTranslations('account.aiProviders');
  const format = useFormatter();
  const confirmDialog = useDestructiveConfirmDialog();
  const update = useUpdateAiConnection();
  const remove = useDeleteAiConnection();
  const test = useTestStoredAiConnection();
  const [editing, setEditing] = React.useState(false);
  const [label, setLabel] = React.useState(connection.label);
  const [secret, setSecret] = React.useState('');
  const active = connection.status === 'ACTIVE';
  const failure = errorText(update.error ?? remove.error ?? test.error);

  return (
    <li
      className="flex flex-col gap-2 rounded-lg border border-border p-3"
      data-testid="ai-connection"
      data-provider={connection.provider}
    >
      {confirmDialog.element}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{connection.label}</span>
            <Badge variant="outline">{providerName(connection.provider)}</Badge>
            {active ? null : (
              <Badge variant="secondary" data-testid="ai-connection-status">
                {t(`status.${connection.status}`)}
              </Badge>
            )}
          </div>
          <span className="text-xs text-muted-foreground">
            {connection.hint === '' ? t('hintUnknown') : t('endsWith', { hint: connection.hint })}
            {' · '}
            {connection.lastUsedAt === null
              ? t('neverUsed')
              : t('lastUsed', {
                  date: format.dateTime(new Date(connection.lastUsedAt), {
                    day: 'numeric',
                    month: 'numeric',
                    year: 'numeric',
                  }),
                })}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={test.isPending}
            onClick={() => test.mutate(connection.id)}
            data-testid="ai-connection-test"
          >
            {t('testStored')}
          </Button>
          {connection.status === 'REVOKED' ? null : (
            <Button
              variant="ghost"
              size="sm"
              disabled={update.isPending}
              data-testid="ai-connection-toggle"
              onClick={() =>
                update.mutate({
                  connectionId: connection.id,
                  request: { status: active ? 'DISABLED' : 'ACTIVE' },
                })
              }
            >
              {active ? t('disable') : t('enable')}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => setEditing((value) => !value)}>
            {t('edit')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={remove.isPending}
            data-testid="ai-connection-delete"
            onClick={() => {
              void confirmDialog
                .confirm({
                  title: t('deleteTitle', { name: connection.label }),
                  description: t('deleteDescription'),
                  confirmLabel: t('delete'),
                })
                .then((confirmed) => {
                  if (confirmed) remove.mutate(connection.id);
                });
            }}
          >
            {t('delete')}
          </Button>
        </div>
      </div>

      <UsageLine usage={usage} loaded={usageLoaded} />
      {test.data === undefined ? null : <TestResult result={test.data} />}
      <DataProcessingInfo info={dataProcessing} />

      {editing ? (
        <form
          className="flex max-w-md flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const nextLabel = label.trim();
            const request = {
              ...(nextLabel.length > 0 && nextLabel !== connection.label
                ? { label: nextLabel }
                : {}),
              ...(secret.trim().length >= MIN_SECRET_LENGTH ? { secret: secret.trim() } : {}),
            };
            if (Object.keys(request).length === 0) {
              setEditing(false);
              return;
            }
            update.mutate(
              { connectionId: connection.id, request },
              {
                onSuccess: () => {
                  setSecret('');
                  setEditing(false);
                },
              },
            );
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`ai-connection-label-${connection.id}`}>{t('labelLabel')}</Label>
            <Input
              id={`ai-connection-label-${connection.id}`}
              value={label}
              maxLength={120}
              onChange={(event) => setLabel(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`ai-connection-secret-${connection.id}`}>{t('replaceKeyLabel')}</Label>
            <Input
              id={`ai-connection-secret-${connection.id}`}
              type="password"
              autoComplete="off"
              placeholder={t('replaceKeyPlaceholder')}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
            />
          </div>
          <div>
            <Button type="submit" disabled={update.isPending}>
              {t('save')}
            </Button>
          </div>
        </form>
      ) : null}

      {failure !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}
    </li>
  );
}

/**
 * The person's order for the chat: the first connection serving the model's
 * provider answers, the ones after it step in, in order, when it refuses
 * before its answer began. Each change is saved at once, like every other
 * choice in this dialog.
 */
function ChatOrder({
  connections,
  route,
}: {
  connections: readonly AiConnection[];
  route: readonly string[];
}) {
  const t = useTranslations('account.aiProviders');
  const save = useSetAiConnectionRoute();
  const byId = new Map(connections.map((connection) => [connection.id, connection]));
  const ordered = route.filter((id) => byId.has(id));
  const rest = connections.filter((connection) => !ordered.includes(connection.id));

  const store = (next: string[]): void => {
    save.mutate({ purpose: 'chat', connectionIds: next });
  };
  const move = (index: number, by: -1 | 1): void => {
    const next = [...ordered];
    const target = index + by;
    const [moved] = next.splice(index, 1);
    if (moved === undefined || target < 0 || target > next.length) return;
    next.splice(target, 0, moved);
    store(next);
  };

  return (
    <section className="flex flex-col gap-3" aria-labelledby="ai-order-heading">
      <div>
        <h2 id="ai-order-heading" className="text-sm font-semibold">
          {t('orderTitle')}
        </h2>
        <p className="mt-1 max-w-measure text-sm text-muted-foreground">{t('orderIntro')}</p>
      </div>
      {ordered.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="ai-order-empty">
          {t('orderEmpty')}
        </p>
      ) : (
        <ol className="flex flex-col gap-1" data-testid="ai-order">
          {ordered.map((id, index) => {
            const connection = byId.get(id);
            if (connection === undefined) return null;
            return (
              <li
                key={id}
                className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-1.5 text-sm"
              >
                <span className="min-w-0 truncate">
                  {index + 1}. {connection.label}{' '}
                  <span className="text-xs text-muted-foreground">
                    {providerName(connection.provider)}
                  </span>
                </span>
                <span className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('moveUp', { name: connection.label })}
                    disabled={index === 0 || save.isPending}
                    onClick={() => move(index, -1)}
                  >
                    <ArrowUpIcon aria-hidden />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('moveDown', { name: connection.label })}
                    disabled={index === ordered.length - 1 || save.isPending}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDownIcon aria-hidden />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('removeFromOrder', { name: connection.label })}
                    disabled={save.isPending}
                    onClick={() => store(ordered.filter((entry) => entry !== id))}
                  >
                    <XIcon aria-hidden />
                  </Button>
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {rest.length === 0 ? null : (
        <div className="flex max-w-md flex-col gap-1.5">
          <Label htmlFor="ai-order-add">{t('orderAdd')}</Label>
          <Select
            value={null}
            onValueChange={(value) => {
              if (typeof value === 'string' && byId.has(value)) store([...ordered, value]);
            }}
          >
            <SelectTrigger id="ai-order-add" className="w-full" data-testid="ai-order-add">
              <SelectValue placeholder={t('orderAddPlaceholder')}>
                {() => t('orderAddPlaceholder')}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {rest.map((connection) => (
                <SelectItem key={connection.id} value={connection.id}>
                  {connection.label} ({providerName(connection.provider)})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {save.error === null ? null : (
        <Alert variant="destructive">
          <AlertDescription>{errorText(save.error)}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}

function AddConnectionForm({ disabled }: { disabled: boolean }) {
  const t = useTranslations('account.aiProviders');
  const test = useTestAiConnectionKey();
  const create = useCreateAiConnection();
  const [provider, setProvider] = React.useState<UserConnectionProvider>('openrouter');
  const [label, setLabel] = React.useState('');
  const [secret, setSecret] = React.useState('');
  const complete = secret.trim().length >= MIN_SECRET_LENGTH;
  const failure = errorText(create.error ?? test.error);

  const resetResults = (): void => {
    test.reset();
    create.reset();
  };

  return (
    <section className="flex flex-col gap-3" aria-labelledby="ai-add-heading">
      <div>
        <h2 id="ai-add-heading" className="text-sm font-semibold">
          {t('addTitle')}
        </h2>
        <p className="mt-1 max-w-measure text-sm text-muted-foreground">{t('addIntro')}</p>
      </div>
      <form
        className="flex max-w-md flex-col gap-3"
        data-testid="ai-connection-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!complete || disabled) return;
          create.mutate(
            {
              provider,
              secret: secret.trim(),
              ...(label.trim().length === 0 ? {} : { label: label.trim() }),
            },
            {
              onSuccess: () => {
                setSecret('');
                setLabel('');
                test.reset();
              },
            },
          );
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ai-connection-provider">{t('providerLabel')}</Label>
          <Select
            value={provider}
            onValueChange={(value) => {
              if (!isUserConnectionProvider(value)) return;
              setProvider(value);
              resetResults();
            }}
          >
            <SelectTrigger
              id="ai-connection-provider"
              className="w-full"
              data-testid="ai-connection-provider"
            >
              <SelectValue>{() => providerName(provider)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {USER_CONNECTION_PROVIDERS.map((entry) => (
                <SelectItem key={entry} value={entry}>
                  {providerName(entry)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{t(`providerHints.${provider}`)}</p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ai-connection-name">{t('labelLabel')}</Label>
          <Input
            id="ai-connection-name"
            value={label}
            maxLength={120}
            placeholder={providerName(provider)}
            onChange={(event) => setLabel(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ai-connection-secret">{t('keyLabel')}</Label>
          <Input
            id="ai-connection-secret"
            type="password"
            autoComplete="off"
            data-testid="ai-connection-secret"
            value={secret}
            onChange={(event) => {
              setSecret(event.target.value);
              resetResults();
            }}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!complete || test.isPending}
            data-testid="ai-connection-test-new"
            onClick={() => test.mutate({ provider, secret: secret.trim() })}
          >
            {t('test')}
          </Button>
          <Button
            type="submit"
            disabled={!complete || disabled || create.isPending}
            data-testid="ai-connection-save"
          >
            {t('add')}
          </Button>
        </div>
        {test.data === undefined ? null : <TestResult result={test.data} />}
        {create.isSuccess ? <p className="text-xs text-success">{t('added')}</p> : null}
        {failure !== null ? (
          <Alert variant="destructive">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        ) : null}
      </form>
      <p className="max-w-measure text-xs text-muted-foreground">{t('footnote')}</p>
    </section>
  );
}
