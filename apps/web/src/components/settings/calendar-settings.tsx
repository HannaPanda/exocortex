'use client';

import { CalendarIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type CalendarAccount,
  type CalendarConnectionProblem,
  calendarConnectionProblemSchema,
  type CalendarConnectionTestResponse,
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
  useCalendarAccounts,
  useConnectCalendarAccount,
  useDisconnectCalendarAccount,
  useSyncCalendarAccount,
  useTestCalendarConnection,
  useUpdateCalendarAccount,
} from '@/lib/api/calendar-account-queries';
import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';
import { useWorkspaces } from '@/lib/api/workspace-queries';
import { useFormatter } from '@/lib/formatter';

/**
 * One's own calendars (issue #379, ADR-109): the "Kalender" group of the
 * settings dialog.
 *
 * The password field only ever writes. A stored password never comes back,
 * so there is nothing to prefill; changing it means typing the new one, and
 * the server checks it before it replaces the old.
 */
export function CalendarSettings() {
  return (
    <div className="flex flex-col gap-6">
      <CalendarAccountList />
      <Separator />
      <ConnectCalendarForm />
    </div>
  );
}

/** The problem class of a failed check or connect, when the error carries one. */
function problemOf(error: unknown): CalendarConnectionProblem | null {
  if (!(error instanceof ApiError) || error.code !== 'calendar_connection_failed') return null;
  const details = error.details as { problem?: unknown } | null | undefined;
  const parsed = calendarConnectionProblemSchema.safeParse(details?.problem);
  return parsed.success ? parsed.data : null;
}

function useErrorText(): (error: unknown) => string | null {
  const t = useTranslations('account.calendars');
  return (error) => {
    if (error === null || error === undefined) return null;
    const problem = problemOf(error);
    if (problem !== null) return t(`problems.${problem}`);
    return messageForCode(error instanceof ApiError ? error.code : undefined);
  };
}

function CalendarAccountList() {
  const t = useTranslations('account.calendars');
  const query = useCalendarAccounts();

  if (query.isPending || query.data === undefined) {
    return <LoadingState label={t('loading')} variant="skeleton" rows={2} />;
  }

  return (
    <section className="flex flex-col gap-3" aria-labelledby="calendar-accounts-heading">
      <h2 id="calendar-accounts-heading" className="text-sm font-semibold">
        {t('title')}
      </h2>
      {query.data.accounts.length === 0 ? (
        <EmptyState
          icon={CalendarIcon}
          title={t('emptyTitle')}
          description={t('emptyDescription')}
          className="rounded-lg border border-dashed border-border"
        />
      ) : (
        <ul className="flex flex-col gap-3">
          {query.data.accounts.map((account) => (
            <AccountRow key={account.id} account={account} />
          ))}
        </ul>
      )}
    </section>
  );
}

function AccountRow({ account }: { account: CalendarAccount }) {
  const t = useTranslations('account.calendars');
  const format = useFormatter();
  const errorText = useErrorText();
  const confirmDialog = useDestructiveConfirmDialog();
  const sync = useSyncCalendarAccount();
  const update = useUpdateCalendarAccount();
  const disconnect = useDisconnectCalendarAccount();
  const [editing, setEditing] = React.useState(false);
  const [password, setPassword] = React.useState('');
  const personal = account.source === 'personal';
  const host = account.baseUrl === null ? null : new URL(account.baseUrl).host;

  const status =
    account.lastError !== null
      ? t('status.error', { error: account.lastError })
      : account.lastSyncedAt === null
        ? t('status.never')
        : t('status.synced', {
            date: format.dateTime(new Date(account.lastSyncedAt), {
              day: 'numeric',
              month: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
            }),
          });
  const failure = errorText(update.error ?? disconnect.error ?? sync.error);

  return (
    <li
      className="flex flex-col gap-2 rounded-lg border border-border p-3"
      data-testid="calendar-account"
    >
      {confirmDialog.element}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{account.displayName}</span>
            {personal ? null : <Badge variant="outline">{t('deploymentBadge')}</Badge>}
            {account.enabled ? null : <Badge variant="secondary">{t('disabledBadge')}</Badge>}
          </div>
          <span className="text-xs text-muted-foreground">
            {t('login', {
              username: account.username,
              host: host ?? t('defaultHost'),
              workspace: account.workspaceName ?? account.workspaceId,
            })}
          </span>
          <span
            className={
              account.lastError === null
                ? 'text-xs text-muted-foreground'
                : 'text-xs text-destructive'
            }
            data-testid="calendar-account-status"
          >
            {status}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={sync.isPending}
            onClick={() => sync.mutate(account.id)}
            data-testid="calendar-account-sync"
          >
            {t('sync')}
          </Button>
          {personal ? (
            <>
              <Button variant="ghost" size="sm" onClick={() => setEditing((value) => !value)}>
                {t('changePassword')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={disconnect.isPending}
                data-testid="calendar-account-disconnect"
                onClick={() => {
                  void confirmDialog
                    .confirm({
                      title: t('disconnectTitle', { name: account.displayName }),
                      description: t('disconnectDescription'),
                      confirmLabel: t('disconnect'),
                    })
                    .then((confirmed) => {
                      if (confirmed) disconnect.mutate(account.id);
                    });
                }}
              >
                {t('disconnect')}
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {sync.isSuccess ? <p className="text-xs text-muted-foreground">{t('syncQueued')}</p> : null}

      {editing ? (
        <form
          className="flex max-w-md items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (password.length === 0) return;
            update.mutate(
              { accountId: account.id, request: { password } },
              {
                onSuccess: () => {
                  setPassword('');
                  setEditing(false);
                },
              },
            );
          }}
        >
          <div className="flex flex-1 flex-col gap-1.5">
            <Label htmlFor={`calendar-password-${account.id}`}>{t('newPasswordLabel')}</Label>
            <Input
              id={`calendar-password-${account.id}`}
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={password.length === 0 || update.isPending}>
            {t('savePassword')}
          </Button>
        </form>
      ) : null}

      {failure !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}

      {account.calendars.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('noCalendarsYet')}</p>
      ) : (
        <ul className="flex flex-col gap-1 text-sm" data-testid="calendar-account-calendars">
          {account.calendars.map((calendar) => (
            <li key={calendar.id} className="flex flex-wrap items-center gap-2">
              <Link
                href={`/arbeitsbereich/${account.workspaceId}/seite/${calendar.documentId}`}
                className="underline-offset-4 hover:underline"
              >
                {calendar.name}
              </Link>
              <span className="text-xs text-muted-foreground">
                {t(`kinds.${calendar.component}`)}
                {calendar.lastError === null ? '' : ` · ${calendar.lastError}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function ConnectCalendarForm() {
  const t = useTranslations('account.calendars');
  const errorText = useErrorText();
  const workspaces = useWorkspaces();
  const test = useTestCalendarConnection();
  const connect = useConnectCalendarAccount();
  const [baseUrl, setBaseUrl] = React.useState('');
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [displayName, setDisplayName] = React.useState('');
  const [workspaceId, setWorkspaceId] = React.useState<string | null>(null);

  const targets = (workspaces.data ?? []).filter(
    (workspace) => !workspace.isMemory && workspace.role !== 'GUEST',
  );
  const chosen = workspaceId ?? targets[0]?.id ?? null;
  const https = baseUrl.trim().startsWith('https://');
  const complete = https && username.trim().length > 0 && password.length > 0;
  const credentials = { baseUrl: baseUrl.trim(), username: username.trim(), password };

  const resetResults = (): void => {
    test.reset();
    connect.reset();
  };

  const failure = errorText(connect.error ?? test.error);

  return (
    <section className="flex flex-col gap-3" aria-labelledby="calendar-connect-heading">
      <div>
        <h2 id="calendar-connect-heading" className="text-sm font-semibold">
          {t('connectTitle')}
        </h2>
        <p className="mt-1 max-w-measure text-sm text-muted-foreground">{t('connectIntro')}</p>
      </div>
      <form
        className="flex max-w-md flex-col gap-3"
        data-testid="calendar-connect-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!complete || chosen === null) return;
          connect.mutate(
            {
              ...credentials,
              workspaceId: chosen,
              ...(displayName.trim().length === 0 ? {} : { displayName: displayName.trim() }),
            },
            {
              onSuccess: () => {
                setPassword('');
                setBaseUrl('');
                setUsername('');
                setDisplayName('');
                test.reset();
              },
            },
          );
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="calendar-address">{t('addressLabel')}</Label>
          <Input
            id="calendar-address"
            type="url"
            inputMode="url"
            autoComplete="url"
            placeholder="https://dav.mailbox.org/"
            value={baseUrl}
            aria-invalid={baseUrl.trim().length > 0 && !https}
            onChange={(event) => {
              setBaseUrl(event.target.value);
              resetResults();
            }}
          />
          {baseUrl.trim().length > 0 && !https ? (
            <p className="text-xs text-destructive">{t('httpsOnly')}</p>
          ) : null}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="calendar-username">{t('usernameLabel')}</Label>
          <Input
            id="calendar-username"
            autoComplete="username"
            spellCheck={false}
            value={username}
            onChange={(event) => {
              setUsername(event.target.value);
              resetResults();
            }}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="calendar-password">{t('passwordLabel')}</Label>
          <Input
            id="calendar-password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              resetResults();
            }}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="calendar-workspace">{t('workspaceLabel')}</Label>
          <Select value={chosen} onValueChange={(next) => setWorkspaceId(next)}>
            <SelectTrigger id="calendar-workspace" className="w-full">
              <SelectValue>
                {() =>
                  targets.find((workspace) => workspace.id === chosen)?.name ??
                  t('workspacePlaceholder')
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {targets.map((workspace) => (
                <SelectItem key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{t('workspaceHint')}</p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="calendar-name">{t('nameLabel')}</Label>
          <Input
            id="calendar-name"
            value={displayName}
            placeholder={t('namePlaceholder')}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </div>

        <ConnectionMessages failure={failure} result={test.data} connected={connect.isSuccess} />

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!complete || test.isPending}
            onClick={() => test.mutate(credentials)}
            data-testid="calendar-test"
          >
            {test.isPending ? t('testing') : t('test')}
          </Button>
          <Button
            type="submit"
            disabled={!complete || chosen === null || connect.isPending}
            data-testid="calendar-connect"
          >
            {connect.isPending ? t('connecting') : t('connect')}
          </Button>
        </div>
        <p className="max-w-measure text-xs text-muted-foreground">{t('footnote')}</p>
      </form>
    </section>
  );
}

/** What the last test or connect said: a problem, the calendars found, or done. */
function ConnectionMessages({
  failure,
  result,
  connected,
}: {
  failure: string | null;
  result: CalendarConnectionTestResponse | undefined;
  connected: boolean;
}) {
  const t = useTranslations('account.calendars');
  return (
    <>
      {failure !== null ? (
        <Alert variant="destructive" data-testid="calendar-connect-error">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}
      {result !== undefined && !result.ok && result.problem !== null ? (
        <Alert variant="destructive" data-testid="calendar-test-problem">
          <AlertDescription>{t(`problems.${result.problem}`)}</AlertDescription>
        </Alert>
      ) : null}
      {result?.ok === true ? (
        <p className="text-sm text-success" data-testid="calendar-test-ok">
          {result.calendars.length === 0
            ? t('testOkEmpty')
            : t('testOk', {
                names: result.calendars
                  .map((calendar) => `${calendar.name} (${t(`kinds.${calendar.component}`)})`)
                  .join(', '),
              })}
        </p>
      ) : null}
      {connected ? (
        <p className="text-sm text-success" data-testid="calendar-connected">
          {t('connected')}
        </p>
      ) : null}
    </>
  );
}
