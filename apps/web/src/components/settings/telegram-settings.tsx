'use client';

import { CheckIcon, CopyIcon, ExternalLinkIcon, SendIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type TelegramChannelStatus, type TelegramPairingCodeResponse } from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  Button,
  EmptyState,
  Label,
  LoadingState,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Switch,
} from '@exocortex/ui';

import { useDestructiveConfirmDialog } from '@/components/editor/destructive-confirm';
import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';
import {
  useCreateTelegramPairingCode,
  useSetTelegramApprovalButtons,
  useTelegramChannel,
  useUnlinkTelegramChannel,
  useUpdateTelegramChannel,
} from '@/lib/api/telegram-queries';
import { useWorkspaces } from '@/lib/api/workspace-queries';
import { useFormatter } from '@/lib/formatter';

/** The value the workspace select uses for "the first of my list". */
const FIRST_WORKSPACE = 'first';

/**
 * The pauses offered before a new conversation begins by itself (issue
 * #426), in minutes; 0 is never. A value set over MCP that is not among them
 * is shown as well, so the select never hides what is stored.
 */
const PAUSE_CHOICES = [0, 30, 60, 120, 240, 480, 720, 1440] as const;

const DATE_TIME = {
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
} as const;

function errorText(error: unknown): string | null {
  if (error === null || error === undefined) return null;
  return messageForCode(error instanceof ApiError ? error.code : undefined);
}

/**
 * "Telegram" in the settings dialog (issue #211, ADR-134): link a private
 * Telegram chat to the account with a one-time code, choose where its
 * conversations go and after how long a pause a new one begins (issue #426),
 * switch the approval buttons (ADR-137), unlink it. The code is shown once, right here, and the
 * page watches for the pairing while it waits, because it happens in the
 * messenger and nothing else would tell this page.
 */
export function TelegramSettings() {
  const t = useTranslations('account.telegram');
  const [issued, setIssued] = React.useState<TelegramPairingCodeResponse | null>(null);
  const query = useTelegramChannel();
  const status = query.data;

  if (query.isPending || status === undefined) {
    return <LoadingState label={t('loading')} variant="skeleton" rows={2} />;
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3" aria-labelledby="telegram-heading">
        <h2 id="telegram-heading" className="text-sm font-semibold">
          {t('title')}
        </h2>
        <p className="max-w-measure text-sm text-muted-foreground">{t('intro')}</p>
        {!status.available ? (
          <EmptyState
            icon={SendIcon}
            title={t('unavailableTitle')}
            description={t('unavailableDescription')}
            className="rounded-lg border border-dashed border-border"
          />
        ) : status.link === null ? (
          <PairingPanel
            status={status}
            // Shown while it can still be redeemed; a used or replaced code has done its work.
            issued={status.pendingCodeExpiresAt === null ? null : issued}
            onIssued={setIssued}
          />
        ) : (
          <LinkedPanel status={status} link={status.link} />
        )}
      </section>
      {status.available ? (
        <>
          <Separator />
          <section className="flex flex-col gap-2" aria-labelledby="telegram-how-heading">
            <h2 id="telegram-how-heading" className="text-sm font-semibold">
              {t('howTitle')}
            </h2>
            <ul className="flex max-w-measure list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
              <li>{t('howMessage')}</li>
              <li>{t('howCommands')}</li>
              <li>{t('howBrowser')}</li>
              <li>{t('howPrivacy')}</li>
            </ul>
          </section>
        </>
      ) : null}
    </div>
  );
}

function PairingPanel({
  status,
  issued,
  onIssued,
}: {
  status: TelegramChannelStatus;
  issued: TelegramPairingCodeResponse | null;
  onIssued: (code: TelegramPairingCodeResponse) => void;
}) {
  const t = useTranslations('account.telegram');
  const format = useFormatter();
  const create = useCreateTelegramPairingCode();
  const [copied, setCopied] = React.useState(false);
  const failure = errorText(create.error);

  async function copy(text: string): Promise<void> {
    await navigator.clipboard.writeText(text);
    setCopied(true);
  }

  return (
    <div className="flex flex-col gap-3" data-testid="telegram-pairing">
      <p className="max-w-measure text-sm">
        {status.botUsername === null
          ? t('pairStepsNoBot')
          : t('pairSteps', { bot: `@${status.botUsername}` })}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          onClick={() =>
            create.mutate(undefined, {
              onSuccess: (code) => {
                setCopied(false);
                onIssued(code);
              },
            })
          }
          disabled={create.isPending}
          data-testid="telegram-create-code"
        >
          <SendIcon className="size-4" /> {issued === null ? t('createCode') : t('createNewCode')}
        </Button>
        {issued === null && status.pendingCodeExpiresAt !== null ? (
          <span className="text-xs text-muted-foreground">
            {t('pendingHint', {
              until: format.dateTime(new Date(status.pendingCodeExpiresAt), DATE_TIME),
            })}
          </span>
        ) : null}
      </div>
      {issued === null ? null : (
        <div
          className="flex max-w-md flex-col gap-3 rounded-lg border border-border p-3"
          data-testid="telegram-code"
          aria-live="polite"
        >
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{t('codeLabel')}</span>
            <code className="font-mono text-lg tracking-widest select-all">
              {issued.startCommand}
            </code>
            <span className="text-xs text-muted-foreground">
              {t('codeExpires', {
                until: format.dateTime(new Date(issued.expiresAt), DATE_TIME),
              })}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {issued.deepLink === null ? null : (
              <Button
                size="sm"
                render={<a href={issued.deepLink} target="_blank" rel="noopener noreferrer" />}
                data-testid="telegram-open-bot"
              >
                <ExternalLinkIcon className="size-4" /> {t('openBot')}
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => void copy(issued.startCommand)}>
              {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}{' '}
              {copied ? t('copied') : t('copy')}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t('waiting')}</p>
        </div>
      )}
      {failure === null ? null : (
        <Alert variant="destructive">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function LinkedPanel({
  status,
  link,
}: {
  status: TelegramChannelStatus;
  link: NonNullable<TelegramChannelStatus['link']>;
}) {
  const t = useTranslations('account.telegram');
  const format = useFormatter();
  const workspaces = useWorkspaces();
  const update = useUpdateTelegramChannel();
  const unlink = useUnlinkTelegramChannel();
  const buttons = useSetTelegramApprovalButtons();
  const confirmDialog = useDestructiveConfirmDialog();
  const failure = errorText(update.error ?? unlink.error ?? buttons.error);

  const targets = (workspaces.data ?? []).filter((workspace) => !workspace.isMemory);
  const selected = link.workspaceId ?? FIRST_WORKSPACE;
  const firstName =
    link.workspaceId === null ? link.effectiveWorkspaceName : (targets[0]?.name ?? null);
  const firstLabel =
    firstName === null ? t('workspaceFirstPlain') : t('workspaceFirst', { name: firstName });

  return (
    <div className="flex flex-col gap-4" data-testid="telegram-linked">
      {confirmDialog.element}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="font-medium">
            {status.botUsername === null
              ? t('linkedTitleNoBot')
              : t('linkedTitle', { bot: `@${status.botUsername}` })}
          </span>
          <span className="text-xs text-muted-foreground">
            {t('linkedSince', { date: format.dateTime(new Date(link.linkedAt), DATE_TIME) })}
            {link.lastMessageAt === null
              ? ''
              : ` · ${t('lastMessage', {
                  date: format.dateTime(new Date(link.lastMessageAt), DATE_TIME),
                })}`}
          </span>
          {link.conversationId === null ? null : (
            <Link
              href={`/chats?fortsetzen=${encodeURIComponent(link.conversationId)}`}
              className="text-xs underline-offset-4 hover:underline"
            >
              {t('openConversation')}
            </Link>
          )}
        </div>
        <Button
          variant="ghost"
          size="sm"
          disabled={unlink.isPending}
          data-testid="telegram-unlink"
          onClick={() => {
            void confirmDialog
              .confirm({
                title: t('unlinkTitle'),
                description: t('unlinkDescription'),
                confirmLabel: t('unlink'),
              })
              .then((confirmed) => {
                if (confirmed) unlink.mutate();
              });
          }}
        >
          {t('unlink')}
        </Button>
      </div>

      <div className="flex max-w-md flex-col gap-1.5">
        <Label htmlFor="telegram-workspace">{t('workspaceLabel')}</Label>
        <Select
          value={selected}
          onValueChange={(next) => {
            if (next === null) return;
            update.mutate({ workspaceId: next === FIRST_WORKSPACE ? null : next });
          }}
          disabled={update.isPending}
        >
          <SelectTrigger
            id="telegram-workspace"
            className="w-full"
            data-testid="telegram-workspace"
          >
            <SelectValue>
              {() =>
                selected === FIRST_WORKSPACE
                  ? firstLabel
                  : (targets.find((workspace) => workspace.id === selected)?.name ??
                    link.effectiveWorkspaceName ??
                    firstLabel)
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={FIRST_WORKSPACE}>{firstLabel}</SelectItem>
            {targets.map((workspace) => (
              <SelectItem key={workspace.id} value={workspace.id}>
                {workspace.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{t('workspaceHint')}</p>
      </div>

      <PauseSelect
        value={link.newConversationAfterMinutes}
        disabled={update.isPending}
        onChange={(minutes) => update.mutate({ newConversationAfterMinutes: minutes })}
      />

      <div className="flex items-start gap-3">
        <Switch
          id="telegram-approval-buttons"
          checked={link.approvalButtons}
          onCheckedChange={(enabled) => buttons.mutate({ enabled })}
          disabled={buttons.isPending}
          aria-describedby="telegram-approval-buttons-hint"
          data-testid="telegram-approval-buttons"
          className="mt-0.5"
        />
        <div className="flex flex-col gap-1">
          <Label htmlFor="telegram-approval-buttons">{t('approvalButtonsLabel')}</Label>
          <p
            id="telegram-approval-buttons-hint"
            className="max-w-measure text-xs text-muted-foreground"
          >
            {t('approvalButtonsHint')}
          </p>
        </div>
      </div>

      {failure === null ? null : (
        <Alert variant="destructive">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

/** After how long a pause the next message from Telegram starts a new conversation (issue #426). */
function PauseSelect({
  value,
  disabled,
  onChange,
}: {
  value: number;
  disabled: boolean;
  onChange: (minutes: number) => void;
}) {
  const t = useTranslations('account.telegram');
  const choices: number[] = PAUSE_CHOICES.some((choice) => choice === value)
    ? [...PAUSE_CHOICES]
    : [...PAUSE_CHOICES, value].sort((left, right) => left - right);
  const label = (minutes: number): string => {
    if (minutes === 0) return t('pauseNever');
    return minutes % 60 === 0
      ? t('pauseHours', { hours: minutes / 60 })
      : t('pauseMinutes', { minutes });
  };

  return (
    <div className="flex max-w-md flex-col gap-1.5">
      <Label htmlFor="telegram-pause">{t('pauseLabel')}</Label>
      <Select
        value={String(value)}
        onValueChange={(next) => {
          if (next === null) return;
          const minutes = Number(next);
          if (Number.isInteger(minutes) && minutes !== value) onChange(minutes);
        }}
        disabled={disabled}
      >
        <SelectTrigger
          id="telegram-pause"
          className="w-full"
          aria-describedby="telegram-pause-hint"
          data-testid="telegram-pause"
        >
          <SelectValue>{() => label(value)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {choices.map((minutes) => (
            <SelectItem key={minutes} value={String(minutes)}>
              {label(minutes)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p id="telegram-pause-hint" className="text-xs text-muted-foreground">
        {t('pauseHint')}
      </p>
    </div>
  );
}
