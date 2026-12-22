'use client';

import { BookMarkedIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { findRuleCommand } from '@exocortex/contracts';

import { useAiRules } from '@/lib/api/ai-queries';

/** The workspace a transcript belongs to, whose rule pages its commands name. */
export const ChatWorkspaceContext = React.createContext<string | null>(null);

/**
 * Under a question that called a rule page (`/rezept …`, issue #458): which
 * page that was. Read from the rules as they are now, like the server reads
 * them for the run, so a page renamed since is no longer named.
 */
export function CalledRule({ content }: { content: string }) {
  const t = useTranslations('ai.message');
  const workspaceId = React.useContext(ChatWorkspaceContext);
  const rules = useAiRules(content.startsWith('/') ? workspaceId : null);
  const commands = (rules.data ?? []).flatMap((rule) =>
    rule.command === null
      ? []
      : [{ name: rule.command, documentId: rule.documentId, title: rule.title }],
  );
  const called = findRuleCommand(content, commands);
  if (called === null || workspaceId === null) return null;
  return (
    <Link
      href={`/arbeitsbereich/${workspaceId}/seite/${called.documentId}`}
      className="inline-flex max-w-[85%] items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
      data-testid="called-rule"
    >
      <BookMarkedIcon className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{t('calledRule', { title: called.title })}</span>
    </Link>
  );
}
