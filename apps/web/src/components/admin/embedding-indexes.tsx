'use client';

import { useTranslations } from 'next-intl';

import { type EmbeddingIndex } from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  Button,
  ErrorState,
  LoadingState,
  SectionRule,
} from '@exocortex/ui';

import { useDestructiveConfirmDialog } from '@/components/editor/destructive-confirm';
import { useDeleteEmbeddingIndex, useEmbeddingIndexes } from '@/lib/api/embedding-index-queries';

/**
 * The indexes of the semantic search side by side (ADR-146): whether the one
 * being built is complete is the question before changing the model, and an
 * old one is deleted here once nobody wants the way back.
 */
export function EmbeddingIndexesSection() {
  const t = useTranslations('admin.embeddingIndexes');
  const query = useEmbeddingIndexes();
  const remove = useDeleteEmbeddingIndex();
  const confirmDialog = useDestructiveConfirmDialog();

  const onRemove = async (index: EmbeddingIndex) => {
    const confirmed = await confirmDialog.confirm({
      title: t('removeTitle'),
      description: t('removeDescription', { key: index.key }),
      confirmLabel: t('remove'),
    });
    if (confirmed) remove.mutate(index.key);
  };

  return (
    <section
      className="flex flex-col gap-4"
      aria-labelledby="embedding-indexes-heading"
      data-testid="embedding-indexes"
    >
      {confirmDialog.element}
      <SectionRule as="h2" id="embedding-indexes-heading">
        {t('heading')}
      </SectionRule>
      <p className="max-w-measure text-sm text-muted-foreground">{t('intro')}</p>
      {query.isPending ? (
        <LoadingState label={t('loading')} variant="skeleton" rows={2} />
      ) : query.isError ? (
        <ErrorState title={t('loadError')} onRetry={() => void query.refetch()} />
      ) : (
        <>
          {query.data.semanticEnabled ? null : (
            <p className="text-sm text-muted-foreground">{t('off')}</p>
          )}
          {!query.data.localServer &&
          query.data.indexes.some((index) => index.model?.startsWith('local/')) ? (
            <Alert>
              <AlertDescription>{t('noLocalServer')}</AlertDescription>
            </Alert>
          ) : null}
          <ul className="flex flex-col gap-4">
            {query.data.indexes.map((index) => (
              <li
                key={index.key}
                className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 text-sm"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium break-all">{index.key}</span>
                  <span className="text-muted-foreground">
                    {t(`role.${index.role}`)}{' '}
                    {t('counts', { pages: index.pages, passages: index.passages })}
                  </span>
                  {index.missingPages === null ? null : (
                    <span className="text-muted-foreground tabular-nums">
                      {t('missing', { count: index.missingPages })}
                    </span>
                  )}
                </div>
                {index.role === 'retired' ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={remove.isPending}
                    aria-label={t('removeLabel', { key: index.key })}
                    onClick={() => void onRemove(index)}
                  >
                    {t('remove')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
      {remove.error === null ? null : (
        <Alert variant="destructive">
          <AlertDescription>{remove.error.message}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}
