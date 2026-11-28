'use client';

import { ListChecksIcon, ListIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { SettingsDialogContext } from '@/components/settings-dialog/settings-dialog-context';
import { useChatModelsPreference } from '@/lib/api/preferences-queries';

import { useLatest } from './contributions';
import { keywordsOf, type PaletteCommand } from './palette-command';

const ICON = 'size-4 text-muted-foreground';

/**
 * Which models the chat's model menu offers (issue #271).
 *
 * "Modelle im Auswahlmenü wählen" opens the chat group of the settings
 * dialog, where the boxes are; while a choice is stored, a second command
 * clears it, so the whole list is one press away without opening anything.
 * Offered everywhere, like the chat's scrolling: the choice is the person's,
 * and the panel need not be open to change it.
 */
export function useChatModelCommands(): PaletteCommand[] {
  const t = useTranslations('shell.paletteCommands.chatModels');
  const preference = useChatModelsPreference();
  const latest = useLatest(preference);
  const settings = React.useContext(SettingsDialogContext);
  const chosen = preference.slugs.length > 0;

  return React.useMemo(() => {
    const commands: PaletteCommand[] = [];
    if (settings !== null) {
      commands.push({
        id: 'command-chat-models',
        group: 'settings',
        label: t('choose'),
        hint: t('hint'),
        icon: <ListChecksIcon className={ICON} />,
        keywords: keywordsOf(t('keywords')),
        run: () => settings.open('chat'),
      });
    }
    if (chosen) {
      commands.push({
        id: 'command-chat-models-reset',
        group: 'settings',
        label: t('reset'),
        hint: t('hint'),
        icon: <ListIcon className={ICON} />,
        keywords: keywordsOf(t('keywords')),
        run: () => latest.current.change([]),
      });
    }
    return commands;
  }, [chosen, latest, settings, t]);
}
