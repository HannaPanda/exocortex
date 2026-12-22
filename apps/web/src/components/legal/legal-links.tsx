'use client';

import { useTranslations } from 'next-intl';

import { cn } from '@exocortex/ui';

import { useLegalLinks } from '@/lib/api/legal-queries';

/**
 * Imprint, privacy notice and terms of the deployment's operator (issue #149),
 * wherever somebody may look for them: signed out, on a shared page and inside
 * the application. Nothing while the operator set none. They open beside the
 * page, so a half-filled sign-in form is still there afterwards.
 */
export function LegalLinks({ className }: { className?: string }) {
  const t = useTranslations('shell.legal');
  const links = useLegalLinks();
  if (links.length === 0) return null;
  return (
    <nav
      aria-label={t('label')}
      data-testid="legal-links"
      className={cn('flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground', className)}
    >
      {links.map((link) => (
        <a
          key={link.kind}
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-2 hover:text-foreground"
        >
          {t(link.kind)}
        </a>
      ))}
    </nav>
  );
}
