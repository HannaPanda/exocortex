'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { type AiRunInspection, type AiRunTimelineEntry } from '@exocortex/contracts';
import { SectionRule } from '@exocortex/ui';

import { type RunFormat } from './run-inspector-format';

type ToolEntry = Extract<AiRunTimelineEntry, { kind: 'tool_call' }>;
type Translate = ReturnType<typeof useTranslations<'runInspector.provenance'>>;

/** Where a source was read, in the reader's words: an address, a file and pages, a server. */
function place(entry: ToolEntry, t: Translate): string {
  const source = entry.source;
  if (source === undefined) return '';
  if (source.url !== undefined) return source.url;
  if (source.attachmentId !== undefined) {
    const name = entry.sourceFilename ?? t('unnamedFile');
    const from = source.fromPage ?? null;
    const to = source.toPage ?? null;
    if (from === null) return name;
    return to === null || to === from
      ? t('filePage', { name, page: from })
      : t('filePages', { name, from, to });
  }
  if (source.server !== undefined) return t('server', { name: source.server });
  if (source.urls !== undefined) return t('search', { count: source.urls.length });
  // No facts of its own: foreign text a report or a chat carried in (ADR-121).
  return `${t(`origin.${source.origin}`)} (${entry.toolName})`;
}

/**
 * Which foreign source each change followed (issue #397, ADR-121). The
 * sources are numbered in the order the run read them; a change names every
 * source read before it, because which sentence rests on which source only
 * the model knows. Facts only: addresses, files, pages and times.
 */
export function RunProvenance({
  inspection,
  format,
}: {
  inspection: AiRunInspection;
  format: RunFormat;
}) {
  const t = useTranslations('runInspector.provenance');
  const calls = inspection.timeline.filter(
    (entry): entry is ToolEntry => entry.kind === 'tool_call',
  );
  const sources = calls.flatMap((entry) =>
    entry.source === undefined ? [] : [{ entry, index: entry.source.index }],
  );
  const changes = calls.filter((entry) => entry.afterSources !== undefined);
  if (sources.length === 0) return null;
  const workspaceId = inspection.run.workspaceId;
  return (
    <section className="flex flex-col gap-3" data-testid="run-provenance">
      <SectionRule>{t('heading')}</SectionRule>
      <p className="text-meta text-muted-foreground">{t('help')}</p>
      <ol className="flex flex-col gap-1 text-meta">
        {sources.map(({ entry, index }) => (
          <li key={index} className="flex flex-wrap items-baseline gap-x-2">
            <span className="exocortex-numeric text-muted-foreground">
              {t('sourceNumber', { index })}
            </span>
            <span className="break-all">{place(entry, t)}</span>
            <span className="exocortex-numeric text-muted-foreground">
              {t('readAt', { time: format.moment(entry.at) })}
            </span>
          </li>
        ))}
      </ol>
      {changes.length === 0 ? (
        <p className="text-meta text-muted-foreground">{t('noChanges')}</p>
      ) : (
        <ul className="flex flex-col gap-1 text-meta">
          {changes.map((entry) => {
            const documentId = entry.target?.replace(/^(document|page):/, '') ?? null;
            const target =
              entry.targetTitle !== null && documentId !== null ? (
                <Link
                  href={`/arbeitsbereich/${workspaceId}/seite/${documentId}`}
                  className="hover:underline"
                >
                  {entry.targetTitle}
                </Link>
              ) : (
                <code className="font-mono">{entry.toolName}</code>
              );
            return (
              <li key={entry.at + entry.toolName} className="flex flex-wrap items-baseline gap-x-2">
                {target}
                <span className="text-muted-foreground">
                  {t('after', { list: (entry.afterSources ?? []).join(', ') })}
                </span>
                {entry.review === undefined ? null : (
                  <span
                    className={
                      entry.review.verdict === 'passed'
                        ? 'text-muted-foreground'
                        : 'text-foreground'
                    }
                    data-testid="run-provenance-review"
                  >
                    {t(`review.${entry.review.verdict}`)}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
