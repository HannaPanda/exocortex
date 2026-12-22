'use client';

import { MicIcon, Volume2Icon } from 'lucide-react';
import { type useTranslations } from 'next-intl';

import { keywordsOf, type PaletteCommand } from './palette-command';

const ICON = 'size-4 text-muted-foreground';

/**
 * Voice messages (issue #211, ADR-136): one command that opens the chat's
 * settings where the person reads where the audio goes and consents or
 * withdraws, and one for reading answers out (ADR-143), in the same place.
 * Offered everywhere, because the consent is the person's and
 * not the open page's.
 */
export function voiceCommands(
  t: ReturnType<typeof useTranslations<'shell.paletteCommands.voice'>>,
  href: string,
): PaletteCommand[] {
  return [
    {
      id: 'command-voice-messages',
      group: 'settings',
      label: t('label'),
      hint: t('hint'),
      icon: <MicIcon className={ICON} />,
      keywords: keywordsOf(t('keywords')),
      href,
    },
    {
      id: 'command-read-aloud',
      group: 'settings',
      label: t('speechLabel'),
      hint: t('hint'),
      icon: <Volume2Icon className={ICON} />,
      keywords: keywordsOf(t('speechKeywords')),
      href,
    },
  ];
}
