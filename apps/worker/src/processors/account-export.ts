import { randomBytes } from 'node:crypto';

import {
  ACCOUNT_EXPORT_FORMAT_VERSION,
  ACCOUNT_EXPORT_RETENTION_HOURS,
  markdownExportResponseSchema,
  type QUEUE_NAMES,
} from '@exocortex/contracts';
import { type Prisma, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type ExocortexApiClient, ExocortexApiError } from '@exocortex/mcp-tools';
import { type JobHandler } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { collectAccountData } from '../account-export/collect';
import { collectFurtherSections, type ExportSectionFile } from '../account-export/collect-more';
import {
  type JsonRecord,
  type PageEntry,
  type PageOutcome,
  pagePath,
  pageRecord,
} from '../account-export/records';
import { createZip, type ZipFile, ZipTooLargeError } from '../account-export/zip';

export interface AccountExportDependencies {
  prisma: PrismaClient;
  storage: ObjectStorage;
  apiClientFor: ((userId: string) => ExocortexApiClient) | null;
  /** Injected by the tests, which do not want to wait between two pages. */
  sleep?: (milliseconds: number) => Promise<void>;
}

/** 400 ms between two pages keeps an export at 150 requests a minute, half the API's budget. */
const PAGE_SPACING_MS = 400;
const RATE_LIMIT_PAUSE_MS = 20_000;
const RATE_LIMIT_ATTEMPTS = 5;

const defaultSleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * The most an archive may hold before it is packed, uncompressed. The archive
 * is built in memory; a person whose pages are larger than this has a case
 * for a different export, and is told `too_large` rather than taking the
 * worker down with them.
 */
export const ACCOUNT_EXPORT_MAX_BYTES = 512 * 1024 * 1024;

/**
 * Where an export's archive lives: under the person, outside every
 * workspace's prefix, and with a suffix per attempt, so an attempt that lost
 * the race to finish deletes its own archive and never the winner's.
 */
export function accountExportKey(userId: string, exportId: string): string {
  return `account-exports/${userId}/${exportId}-${randomBytes(6).toString('hex')}.zip`;
}

/** What the archive says about itself, first file in it. */
function manifest(input: {
  exportId: string;
  userId: string;
  generatedAt: Date;
  counts: Record<string, number>;
  files: readonly { name: string; count: number }[];
}): JsonRecord {
  return {
    format: 'exocortex-account-export',
    version: ACCOUNT_EXPORT_FORMAT_VERSION,
    exportId: input.exportId,
    accountId: input.userId,
    generatedAt: input.generatedAt.toISOString(),
    counts: input.counts,
    // Every JSON file of the archive with the number of records it holds
    // (an object file counts as one), so a reader knows what to expect
    // before opening any of them.
    index: input.files.map((file) => ({ file: file.name, records: file.count })),
    notes: [
      'Every file is the data of this account only. Other people appear as ids at most.',
      'Pages are the pages this account created, in workspaces it can still read or through a share it still holds, as Markdown.',
      'Uploaded files are listed in uploads.json; downloadPath fetches one while you can still read it.',
      'Records from workspaces you can no longer read keep your own text and carry withheld: no_current_access.',
      'Chat transcripts hold your messages and the assistant answers; tool results are named, not copied.',
      'Work items, questions and proposals keep what you wrote; what others wrote there is counted, not copied.',
      'No password hash, token, key, signing secret, push address or calendar secret is part of this archive.',
      'Description of every file: docs/privacy-data-lifecycle.md in the eXocortex repository.',
    ],
  };
}

const json = (value: unknown): Buffer => Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');

/**
 * One export of a person's own data (issue #150, ADR-128).
 *
 * Claims the row, reads the person's records, asks the API for every
 * page they created as Markdown *as that person*, packs a ZIP, stores it and
 * marks the row ready with an expiry. Never throws: every outcome is written
 * onto the row, because a second attempt would repeat the same work and the
 * person asks again with one click. A row that has finished (ready, failed,
 * closed by the sweep) is left alone.
 */
export function createAccountExportProcessor(
  dependencies: AccountExportDependencies,
): JobHandler<typeof QUEUE_NAMES.accountExport> {
  const { prisma, storage } = dependencies;
  return async ({ payload, logger }) => {
    const { exportId, userId } = payload;
    // A running row is claimed again too: that is a job BullMQ handed back
    // after its worker stopped (a deploy), and it starts over.
    const claimed = await prisma.accountExport.updateMany({
      where: { id: exportId, userId, status: { in: ['PENDING', 'RUNNING'] } },
      data: { status: 'RUNNING', startedAt: new Date() },
    });
    if (claimed.count === 0) {
      logger.info('Account export skipped: already finished or closed', { exportId });
      return;
    }

    try {
      const collected = await collectAccountData(prisma, userId);
      if (collected === null) {
        // The account is gone, and its exports with it by cascade.
        return;
      }

      const files: ZipFile[] = [];
      let bytes = 0;
      const budget = (more: number): void => {
        bytes += more;
        if (bytes > ACCOUNT_EXPORT_MAX_BYTES) {
          throw new ZipTooLargeError('The export is larger than an archive may be');
        }
      };
      const add = (name: string, content: Buffer): void => {
        budget(content.byteLength);
        files.push({ name, content });
      };

      const sections: ExportSectionFile[] = Object.entries(collected.sections).map(
        ([name, section]) => ({
          name: `${name}.json`,
          count: Array.isArray(section) ? section.length : 1,
          content: json(section),
        }),
      );
      for (const section of sections) budget(section.content.byteLength);
      // Read in batches and serialised as they are read, each byte counted
      // against the limit as it is written (issue #150, stage 4).
      sections.push(
        ...(await collectFurtherSections({
          prisma,
          userId,
          access: collected.access,
          pages: collected.pages,
          budget,
        })),
      );

      const pages = await exportPages(dependencies, userId, collected.pages, add, logger);
      const pagesFile = json(pages);
      budget(pagesFile.byteLength);
      sections.push({ name: 'pages.json', count: pages.length, content: pagesFile });

      const counts: Record<string, number> = {};
      for (const section of sections) counts[section.name.replace(/\.json$/u, '')] = section.count;
      counts.pages = pages.filter((page) => 'file' in page).length;
      counts['pages-skipped'] = pages.length - counts.pages;

      const generatedAt = new Date();
      const head: ZipFile[] = [
        {
          name: 'manifest.json',
          content: json(manifest({ exportId, userId, generatedAt, counts, files: sections })),
        },
        ...sections.map((section) => ({ name: section.name, content: section.content })),
      ];
      budget(head[0]?.content.byteLength ?? 0);

      const archive = createZip([...head, ...files], generatedAt);
      const key = accountExportKey(userId, exportId);
      await storage.putObject({
        key,
        body: archive,
        contentType: 'application/zip',
        filename: `exocortex-export-${generatedAt.toISOString().slice(0, 10)}.zip`,
      });

      const finishedAt = new Date();
      const done = await prisma.accountExport.updateMany({
        where: { id: exportId, status: 'RUNNING' },
        data: {
          status: 'READY',
          finishedAt,
          expiresAt: new Date(finishedAt.getTime() + ACCOUNT_EXPORT_RETENTION_HOURS * 3_600_000),
          storageKey: key,
          byteSize: archive.byteLength,
          counts: counts as Prisma.InputJsonValue,
        },
      });
      if (done.count === 0) {
        // The sweep closed it while it ran: nobody will ever be handed this
        // archive, so it must not outlive the decision.
        await storage.deleteObject({ key });
        logger.warn('Account export finished after it was closed; archive deleted', { exportId });
        return;
      }
      logger.info('Account export ready', {
        exportId,
        userId,
        byteSize: archive.byteLength,
        pages: counts.pages,
      });
    } catch (error) {
      const errorCode = error instanceof ZipTooLargeError ? 'too_large' : 'failed';
      logger.error('Account export failed', {
        exportId,
        errorCode,
        reason: error instanceof Error ? error.message : String(error),
      });
      await prisma.accountExport.updateMany({
        where: { id: exportId, status: 'RUNNING' },
        data: { status: 'FAILED', finishedAt: new Date(), errorCode },
      });
    }
  };
}

/**
 * Every page as the export route renders it for the person. A page the API
 * refuses (the person lost access between the query and the request) is
 * skipped and named; any other failure of one page is named too, so a single
 * broken page never costs the person the rest of their archive.
 *
 * One page at a time, spaced like the Notion import's writes: the API allows
 * 300 requests a minute from one address, and the worker shares loopback with
 * every AI run's tool calls. A service token lives minutes, so a client is
 * made per page rather than once for a run that can take longer.
 */
async function exportPages(
  dependencies: AccountExportDependencies,
  userId: string,
  pages: readonly PageEntry[],
  add: (name: string, content: Buffer) => void,
  logger: Logger,
): Promise<JsonRecord[]> {
  const { apiClientFor } = dependencies;
  if (apiClientFor === null && pages.length > 0) {
    logger.warn('Account export without pages: SERVICE_TOKEN_SECRET is not configured');
  }
  const sleep = dependencies.sleep ?? defaultSleep;
  const records: JsonRecord[] = [];
  for (const page of pages) {
    const outcome: PageOutcome =
      apiClientFor === null
        ? { skipped: 'failed' }
        : await exportPage(() => apiClientFor(userId), page, add, logger, sleep);
    records.push(pageRecord(page, outcome));
  }
  return records;
}

async function exportPage(
  client: () => ExocortexApiClient,
  page: PageEntry,
  add: (name: string, content: Buffer) => void,
  logger: Logger,
  sleep: (milliseconds: number) => Promise<void>,
): Promise<PageOutcome> {
  for (let attempt = 1; ; attempt += 1) {
    await sleep(PAGE_SPACING_MS);
    try {
      const exported = await client().request({
        method: 'GET',
        path: `/api/documents/${page.documentId}/export/markdown`,
        responseSchema: markdownExportResponseSchema,
      });
      const path = pagePath(page, exported.filename);
      add(path, Buffer.from(exported.markdown, 'utf8'));
      return { path };
    } catch (error) {
      if (error instanceof ZipTooLargeError) throw error;
      if (error instanceof ExocortexApiError) {
        if (error.status === 403 || error.status === 404) return { skipped: 'no_access' };
        if (error.status === 429 && attempt < RATE_LIMIT_ATTEMPTS) {
          await sleep(RATE_LIMIT_PAUSE_MS);
          continue;
        }
      }
      logger.warn('Account export could not read a page', {
        documentId: page.documentId,
        reason: error instanceof Error ? error.message : String(error),
      });
      return { skipped: 'failed' };
    }
  }
}
