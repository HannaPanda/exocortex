'use client';

import { ScaleIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { useLegalLinks } from '@/lib/api/legal-queries';

import { keywordsOf, type PaletteCommand } from './palette-command';

/** The operator's legal pages (issue #149), one command per link that is set. */
export function useLegalCommands(): PaletteCommand[] {
  const t = useTranslations('shell.legal');
  const links = useLegalLinks();
  return React.useMemo(
    () =>
      links.map((link) => ({
        id: `legal-${link.kind}`,
        group: 'navigation' as const,
        label: t(link.kind),
        icon: <ScaleIcon className="size-4 text-muted-foreground" />,
        keywords: keywordsOf(t('keywords')),
        run: () => void window.open(link.url, '_blank', 'noopener,noreferrer'),
      })),
    [links, t],
  );
}
