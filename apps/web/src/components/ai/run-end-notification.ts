'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import { AI_RUN_NOTIFY_AFTER_MS, type AiRunStatus } from '@exocortex/contracts';

import { useChatDoneNotificationPreference } from '@/lib/api/preferences-queries';

import { type EndedRun } from './use-ai-run-tracker';

/**
 * The browser's own notification when an AI chat answer is ready while the
 * tab is out of sight (issue #320).
 *
 * The open tab announces the run it watched. A closed tab and the person's
 * other devices are the push channel's half (`AI_RUN`, ADR-048); both use the
 * same tag, so a device that hears both shows one line. Nothing here ever
 * asks the browser for permission on its own: that happens only on a click
 * in the settings or the palette (`requestNotificationPermission`).
 */

export type NotificationAccess = NotificationPermission | 'unsupported';

/** What the browser currently allows, without asking it anything. */
export function notificationAccess(): NotificationAccess {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return window.Notification.permission;
}

/**
 * Asks the browser for permission. Call this only from a person's own click:
 * browsers ignore or punish a request nobody asked for.
 */
export async function requestNotificationPermission(): Promise<NotificationAccess> {
  if (notificationAccess() === 'unsupported') return 'unsupported';
  try {
    return await window.Notification.requestPermission();
  } catch {
    return notificationAccess();
  }
}

/** Whether an ended run is announced: an ending worth it, a wait worth it, nobody looking. */
export function shouldAnnounceRunEnd(input: {
  status: AiRunStatus;
  startedAtMs: number;
  endedAtMs: number;
  hidden: boolean;
  enabled: boolean;
  access: NotificationAccess;
}): boolean {
  if (!input.enabled || input.access !== 'granted' || !input.hidden) return false;
  // A cancellation was the reader's own act, or somebody else's that the
  // chat already says; neither is news.
  if (input.status !== 'completed' && input.status !== 'failed' && input.status !== 'timed_out') {
    return false;
  }
  return input.endedAtMs - input.startedAtMs >= AI_RUN_NOTIFY_AFTER_MS;
}

/** The tag the push for the same conversation carries, so the two replace each other. */
export function runEndTag(conversationId: string | null, runId: string): string {
  return conversationId === null ? `ai-run:${runId}` : `ai-run:${conversationId}`;
}

async function showNotification(title: string, body: string, tag: string): Promise<void> {
  const options = { body, tag, icon: '/icons/icon-192.png' };
  try {
    // A page notification first: its click comes back to exactly this tab.
    const notification = new window.Notification(title, options);
    notification.addEventListener('click', () => {
      window.focus();
      notification.close();
    });
    return;
  } catch {
    // Android's Chrome refuses the constructor and only shows notifications
    // through the service worker; its click handler focuses the window that
    // already shows this address rather than steering it anywhere.
  }
  const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
  await registration
    ?.showNotification(title, { ...options, data: { url: window.location.href } })
    .catch(() => undefined);
}

/** Announces the run the panel saw end last, once, when it is worth it. */
export function useRunEndNotification(
  ended: EndedRun | null,
  conversation: { title: string | null } | null,
): void {
  const t = useTranslations('ai.runNotification');
  const preference = useChatDoneNotificationPreference();
  const announced = React.useRef<string | null>(null);
  const chatTitle = conversation?.title?.trim() ?? '';

  React.useEffect(() => {
    if (ended === null || announced.current === ended.runId) return;
    announced.current = ended.runId;
    const announce = shouldAnnounceRunEnd({
      ...ended,
      hidden: document.visibilityState === 'hidden',
      enabled: preference.enabled,
      access: notificationAccess(),
    });
    if (!announce) return;
    const title = ended.status === 'completed' ? t('doneTitle') : t('failedTitle');
    const body = chatTitle === '' ? t('untitled') : chatTitle;
    void showNotification(title, body, runEndTag(ended.conversationId, ended.runId));
  }, [ended, chatTitle, preference.enabled, t]);
}
