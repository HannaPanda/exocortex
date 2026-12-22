/**
 * Gives pages files of their own where they show files of another page (issue
 * #414): copies made from a template, or by duplicating a row, before their
 * files were copied with them.
 *
 *   pnpm --filter @exocortex/api documents:repair-shared-files              dry run
 *   pnpm --filter @exocortex/api documents:repair-shared-files -- --apply   copy
 *     --workspace <id>   only this workspace
 *
 * Run `--apply` while nobody has the pages open, best straight after a deploy:
 * the collaboration server holds an open page in memory and writes its own
 * state back over this one (ADR-016). It is idempotent, so a second run finds
 * what a session put back. The dry run names the pages and how much room the
 * copies take; the storage limit of a workspace is not asked here.
 */
import { parseArgs } from 'node:util';

import { WorkspaceAccessService } from '@exocortex/auth';
import { loadApiEnv } from '@exocortex/config';
import { createPrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';
import { QueueRegistry } from '@exocortex/queue';
import { S3ObjectStorage } from '@exocortex/storage';

import { AttachmentCopyService } from '../src/attachments/attachment-copy.service';
import { PageFileCopyService } from '../src/attachments/page-file-copy.service';
import { repairSharedFiles } from '../src/attachments/shared-file-repair';

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((token) => token !== '--'),
    options: { apply: { type: 'boolean', default: false }, workspace: { type: 'string' } },
  });
  const env = loadApiEnv();
  const logger = createLogger({ name: 'repair-shared-files', level: 'warn', pretty: true });
  const prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });
  const queues = new QueueRegistry({ redisUrl: env.REDIS_URL, logger });
  const storage = new S3ObjectStorage({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    logger,
  });
  const files = new AttachmentCopyService(prisma, storage, queues, logger);
  const pageFiles = new PageFileCopyService(
    prisma,
    queues,
    logger,
    new WorkspaceAccessService(prisma),
    files,
  );
  const total = { pages: 0, files: 0, bytes: 0, left: 0, repaired: 0 };
  try {
    const pages = await prisma.document.findMany({
      where: values.workspace === undefined ? {} : { workspaceId: values.workspace },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    for (const { id } of pages) {
      const finding = await repairSharedFiles(
        { prisma, pageFiles },
        { documentId: id, apply: values.apply === true },
      );
      if (finding === null) continue;
      total.pages += 1;
      total.files += finding.files;
      total.bytes += finding.bytes;
      total.left += finding.left;
      if (finding.repaired) total.repaired += 1;
      console.log(
        `${id}: ${finding.files} file(s), ${finding.bytes} bytes, ${finding.left} left` +
          (finding.repaired ? ', repaired' : ''),
      );
    }
    console.log(
      `\n${pages.length} pages read, ${total.pages} show files of another page: ` +
        `${total.files} file(s), ${total.bytes} bytes, ${total.left} left, ${total.repaired} page(s) repaired.`,
    );
  } finally {
    await queues.close();
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error('Failed to repair shared files:', error instanceof Error ? error.message : error);
  process.exit(1);
});
