import { Inject, Injectable } from '@nestjs/common';

import {
  type OpsNoticeListQuery,
  type OpsNoticeListResponse,
  opsNoticeMessageSchema,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { opsNoticeWords } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';

import { readerLocale, type ReaderLocaleHeaders } from '../common/reader-locale';
import { PRISMA } from '../platform/platform-tokens';

/**
 * The operational notices the admins were sent, newest first (issue #385,
 * ADR-111). The rows hold facts; the words are rendered in the reader's
 * language, the same way the push and the Telegram line rendered them.
 */
@Injectable()
export class OpsNoticesService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async list(
    userId: string,
    query: OpsNoticeListQuery,
    headers: ReaderLocaleHeaders,
  ): Promise<OpsNoticeListResponse> {
    const [locale, rows] = await Promise.all([
      readerLocale(this.prisma, userId, headers),
      this.prisma.opsNotice.findMany({ orderBy: { sentAt: 'desc' }, take: query.limit }),
    ]);
    const t = serverTranslator(locale, 'push');
    const notices: OpsNoticeListResponse['notices'] = [];
    for (const row of rows) {
      // A message this build no longer knows is skipped rather than guessed.
      const message = opsNoticeMessageSchema.safeParse(row.message);
      if (!message.success) continue;
      const facts = {
        message: message.data,
        model: row.model,
        count: row.count,
        costMicroUsd: row.costMicroUsd,
      };
      notices.push({
        id: row.id,
        kind: row.kind,
        message: message.data,
        model: row.model,
        count: row.count,
        costUsd: row.costMicroUsd === null ? null : row.costMicroUsd / 1_000_000,
        sentAt: row.sentAt.toISOString(),
        ...opsNoticeWords(t, facts, locale),
      });
    }
    return { notices };
  }
}
