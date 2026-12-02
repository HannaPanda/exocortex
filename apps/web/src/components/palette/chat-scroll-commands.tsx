'use client';

import { ArrowDownToLineIcon, ArrowUpToLineIcon, BellIcon, BellOffIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  notificationAccess,
  requestNotificationPermission,
} from '@/components/ai/run-end-notification';
import {
  useChatDoneNotificationPreference,
  useChatScrollPreference,
} from '@/lib/api/preferences-queries';

import { useLatest } from './contributions';
import { keywordsOf, type PaletteCommand } from './palette-command';

const ICON = 'size-4 text-muted-foreground';

/**
 * Switching how the AI chat scrolls while an answer arrives (issue #282).
 *
 * One command named by what the press does, like showing and hiding the
 * navigation: "am Antwortanfang bleiben" while the chat follows, "mitlaufen"
 * while it stays. Offered everywhere, because the choice is the person's and
 * not the open page's, and the panel need not be open to change it.
 *
 * Beside it the browser notification for a finished answer (issue #320), the
 * same way round. Switching it on from here is a deliberate act, so this is
 * one of the two places that may ask the browser for its permission.
 */
export function useChatScrollCommands(): PaletteCommand[] {
  const t = useTranslations('shell.paletteCommands.chatScroll');
  const tDone = useTranslations('shell.paletteCommands.chatDone');
  const preference = useChatScrollPreference();
  const latest = useLatest(preference);
  const mode = preference.mode;
  const done = useChatDoneNotificationPreference();
  const latestDone = useLatest(done);
  const doneEnabled = done.enabled;

  return React.useMemo(() => {
    const next = mode === 'follow' ? 'answerStart' : 'follow';
    return [
      {
        id: 'command-chat-done-notification',
        group: 'settings',
        label: doneEnabled ? tDone('off') : tDone('on'),
        hint: tDone('hint'),
        icon: doneEnabled ? <BellOffIcon className={ICON} /> : <BellIcon className={ICON} />,
        keywords: keywordsOf(tDone('keywords')),
        run: () => {
          latestDone.current.change(!doneEnabled);
          if (!doneEnabled && notificationAccess() === 'default') {
            void requestNotificationPermission();
          }
        },
      },
      {
        id: 'command-chat-scroll',
        group: 'settings',
        label: next === 'answerStart' ? t('stayAtAnswerStart') : t('follow'),
        hint: t('hint'),
        icon:
          next === 'answerStart' ? (
            <ArrowUpToLineIcon className={ICON} />
          ) : (
            <ArrowDownToLineIcon className={ICON} />
          ),
        keywords: keywordsOf(t('keywords')),
        run: () => latest.current.change(next),
      },
    ];
  }, [mode, t, latest, doneEnabled, tDone, latestDone]);
}
