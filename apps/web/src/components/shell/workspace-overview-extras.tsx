'use client';

import { BellIcon, MessageCircleIcon } from 'lucide-react';
import Link from 'next/link';
import { useNow, useTimeZone, useTranslations } from 'next-intl';
import * as React from 'react';

import type { AiConversation, OverviewUpcomingEntry } from '@exocortex/contracts';
import { Leader, SectionRule, Tooltip, TooltipContent, TooltipTrigger } from '@exocortex/ui';

import { useContinueInPanel } from '@/components/ai/continue-in-panel';
import { useConversationTitle } from '@/components/ai/use-conversation-title';
import { DocumentIcon } from '@/components/document/document-icon';
import { useSettingsDialog } from '@/components/settings-dialog/settings-dialog-context';
import { useAiConversations } from '@/lib/api/ai-queries';
import { useOverviewUpcomingPreference } from '@/lib/api/preferences-queries';
import { usePushDevices } from '@/lib/api/push-queries';
import { useFormatter } from '@/lib/formatter';
import { isPlainClick } from '@/lib/plain-click';

import { upcomingDay } from './upcoming-day';

/**
 * The two blocks of the start page that are about the reader rather than the
 * workspace's pages (issue #353): the chats they were last in, and what is
 * due in the calendar views over the next days. Apart from
 * `workspace-overview.tsx` because both read their own sources, and that file
 * is the page's structure.
 */

/** How many chats the start page lists; the panel's own list holds five. */
const RECENT_CHAT_LIMIT = 4;

function ChatRow({ conversation }: { conversation: AiConversation }) {
  const titleOf = useConversationTitle();
  const format = useFormatter();
  const now = useNow();
  const continueInPanel = useContinueInPanel();
  return (
    <li>
      {/* A link to `/chats?fortsetzen=` for a new tab, which continues it the
          same way; a plain click skips that detour and hands the chat to the
          panel right here. */}
      <Link
        href={`/chats?fortsetzen=${conversation.id}`}
        onClick={(event) => {
          if (!isPlainClick(event)) return;
          event.preventDefault();
          continueInPanel(conversation);
        }}
        data-testid={`overview-chat-${conversation.id}`}
        className="-mx-2 flex items-start gap-3 rounded-md px-2 py-1.5 transition-colors hover:bg-accent"
      >
        <MessageCircleIcon
          className="size-4 shrink-0 translate-y-0.5 text-muted-foreground"
          aria-hidden
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="truncate text-sm font-medium">{titleOf(conversation.title)}</span>
            <Leader />
            <time
              dateTime={conversation.lastMessageAt}
              className="exocortex-numeric shrink-0 text-xs text-muted-foreground"
            >
              {format.relativeTime(new Date(conversation.lastMessageAt), now)}
            </time>
          </span>
          {conversation.documentTitle === null ? null : (
            <span className="block truncate text-xs text-muted-foreground">
              {conversation.documentTitle}
            </span>
          )}
        </span>
      </Link>
    </li>
  );
}

/**
 * The reader's latest chats in this workspace. The same query as the panel's
 * chat switcher, so the start page costs no request the panel would not make,
 * and a chat nobody wrote in yet is left out: there is nothing to go back to.
 */
export function RecentChatsSection({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations('shell.workspaceOverview');
  const conversations = useAiConversations(workspaceId);
  const chats = (conversations.data ?? [])
    .filter((conversation) => conversation.messageCount > 0)
    .slice(0, RECENT_CHAT_LIMIT);
  if (chats.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="overview-chats">
      <SectionRule
        action={
          <Link
            href="/chats"
            className="text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
          >
            {t('chatsAll')}
          </Link>
        }
      >
        <span id="overview-chats">{t('chats')}</span>
      </SectionRule>
      <ul className="flex flex-col">
        {chats.map((conversation) => (
          <ChatRow key={conversation.id} conversation={conversation} />
        ))}
      </ul>
    </section>
  );
}

/** "Heute, 14:30", "Morgen", "Fr., 5. Dez.", "bis Sa., 6. Dez." */
function useUpcomingLabel(): (entry: OverviewUpcomingEntry) => string {
  const t = useTranslations('shell.workspaceOverview');
  const format = useFormatter();
  const now = useNow();
  const timeZone = useTimeZone() ?? 'UTC';
  return (entry) => {
    const startsAt = new Date(entry.startsAt);
    const span = {
      startsAt,
      endsAt: entry.endsAt === null ? null : new Date(entry.endsAt),
      allDay: entry.allDay,
    };
    const zone = entry.allDay ? 'UTC' : undefined;
    const date = (value: Date) =>
      format.dateTime(value, { weekday: 'short', day: 'numeric', month: 'short', timeZone: zone });
    const day = upcomingDay(span, now, timeZone);
    if (day.kind === 'running') return t('upcomingUntil', { day: date(day.until) });
    const name =
      day.kind === 'today'
        ? t('upcomingToday')
        : day.kind === 'tomorrow'
          ? t('upcomingTomorrow')
          : date(startsAt);
    if (entry.allDay) return name;
    return t('upcomingAt', {
      day: name,
      time: format.dateTime(startsAt, { hour: 'numeric', minute: '2-digit' }),
    });
  };
}

function UpcomingRow({
  workspaceId,
  entry,
}: {
  workspaceId: string;
  entry: OverviewUpcomingEntry;
}) {
  const label = useUpcomingLabel();
  return (
    <li>
      <Link
        href={`/arbeitsbereich/${workspaceId}/seite/${entry.id}`}
        data-testid={`overview-upcoming-${entry.id}`}
        className="-mx-2 flex items-start gap-3 rounded-md px-2 py-1.5 transition-colors hover:bg-accent"
      >
        <DocumentIcon
          icon={entry.icon}
          iconColor={entry.iconColor}
          type={entry.type}
          className="size-4 shrink-0 translate-y-0.5 text-sm text-muted-foreground"
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="truncate text-sm font-medium">{entry.title}</span>
            <Leader />
            <time
              dateTime={entry.startsAt}
              className="exocortex-numeric shrink-0 text-xs text-muted-foreground"
            >
              {label(entry)}
            </time>
          </span>
          {/* The database is the row's address; the path above it would only
              repeat where the database hangs. */}
          <span className="block truncate text-xs text-muted-foreground">
            {entry.path.at(-1)?.title ?? entry.propertyName}
          </span>
        </span>
      </Link>
    </li>
  );
}

/**
 * How to be reminded, said once, where it matters: under the dates, and only
 * while this account has no device that push can reach on a deployment that
 * can send at all. Reminders come from a connected calendar (CalDAV), so the
 * line says that rather than promising one for every date here.
 */
function PushHint() {
  const t = useTranslations('shell.workspaceOverview');
  const settings = useSettingsDialog();
  const devices = usePushDevices(null, true);
  if (devices.data === undefined || !devices.data.configured) return null;
  if (devices.data.devices.length > 0) return null;
  return (
    <p
      className="flex items-start gap-2 text-xs text-muted-foreground"
      data-testid="overview-push-hint"
    >
      <BellIcon className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>
        {t.rich('upcomingPushHint', {
          link: (chunks) => (
            <Link
              href={settings.href('notifications')}
              onClick={(event) => {
                if (!isPlainClick(event)) return;
                event.preventDefault();
                settings.open('notifications');
              }}
              className="underline underline-offset-2 transition-colors hover:text-foreground"
            >
              {chunks}
            </Link>
          ),
        })}
      </span>
    </p>
  );
}

/**
 * "Demnächst fällig": nothing at all while no calendar view has anything
 * ahead, so a workspace without dates never learns the block exists, and a
 * button under it to put it away, which the appearance settings and the
 * palette bring back.
 */
export function UpcomingSection({
  workspaceId,
  entries,
}: {
  workspaceId: string;
  entries: readonly OverviewUpcomingEntry[];
}) {
  const t = useTranslations('shell.workspaceOverview');
  const preference = useOverviewUpcomingPreference();
  if (entries.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="overview-upcoming">
      <SectionRule>
        <span id="overview-upcoming">{t('upcoming')}</span>
      </SectionRule>
      <ul className="flex flex-col">
        {entries.map((entry) => (
          <UpcomingRow key={entry.id} workspaceId={workspaceId} entry={entry} />
        ))}
      </ul>
      <PushHint />
      {/* Under the list rather than in the rule: the side column is narrow,
          and an action beside the heading cut "Demnächst fällig" short. */}
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-testid="overview-upcoming-hide"
              disabled={preference.pending}
              onClick={() => preference.change(false)}
              className="self-start rounded-sm text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
            >
              {t('upcomingHide')}
            </button>
          }
        />
        <TooltipContent>{t('upcomingHideHint')}</TooltipContent>
      </Tooltip>
    </section>
  );
}
