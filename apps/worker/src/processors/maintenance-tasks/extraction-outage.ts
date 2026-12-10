import { notifyAdmins } from './admin-notice';
import { type MaintenanceContext } from './context';

/**
 * How long the oldest file has to have waited before an outage is announced
 * (issue #384). The first retry comes after two minutes, so a file still
 * waiting after five has failed twice: a container that restarts once does
 * not wake anybody, one that stays down does.
 */
export const OUTAGE_ANNOUNCE_AFTER_MS = 5 * 60 * 1000;

/** What the admins are told, decided from counts alone so it is tested without a clock. */
export type OutageMessage =
  | { kind: 'outage'; count: number }
  | { kind: 'recovered'; count: number }
  | { kind: 'givenUp'; count: number };

export interface OutageState {
  /** Files waiting for the engine right now. */
  waiting: number;
  /** When the oldest of them started waiting; null when none waits. */
  oldestWaitingSince: Date | null;
  /** The open outage row, if there is one. */
  open: {
    announced: boolean;
    givenUp: number;
    givenUpAnnounced: number;
  } | null;
  /** PDFs read since the open outage started (only asked when it ends). */
  readSinceStart: number;
}

/**
 * What to do with the outage row and which messages to send (issue #384).
 *
 * One message per outage, not per file; one when it ends, and only when the
 * engine actually read something again, because a queue that emptied by
 * giving up is not a recovery; one per batch of files given up.
 */
export function decideOutage(
  state: OutageState,
  now: Date,
): { action: 'open' | 'close' | 'keep' | 'none'; messages: OutageMessage[] } {
  const { open } = state;
  const messages: OutageMessage[] = [];
  if (open !== null && open.givenUp > open.givenUpAnnounced) {
    messages.push({ kind: 'givenUp', count: open.givenUp - open.givenUpAnnounced });
  }
  if (state.waiting === 0) {
    if (open === null) return { action: 'none', messages };
    if (open.announced && state.readSinceStart > 0) {
      messages.push({ kind: 'recovered', count: state.readSinceStart });
    }
    return { action: 'close', messages };
  }
  const longEnough =
    state.oldestWaitingSince !== null &&
    now.getTime() - state.oldestWaitingSince.getTime() >= OUTAGE_ANNOUNCE_AFTER_MS;
  if (open === null) {
    if (!longEnough) return { action: 'none', messages };
    messages.push({ kind: 'outage', count: state.waiting });
    return { action: 'open', messages };
  }
  if (!open.announced && longEnough) messages.push({ kind: 'outage', count: state.waiting });
  return { action: 'keep', messages };
}

/**
 * Watches the files waiting for the PDF text engine and tells the
 * deployment's admins about an outage, its end and every file given up
 * (issue #384, ADR-110): by push to the devices that list `EXTRACTION`, and
 * over Telegram through Hermes when the calendar's sender is configured.
 * Never names a file or a workspace: only how many.
 */
export async function watchExtractionOutage(context: MaintenanceContext): Promise<void> {
  const { prisma } = context;
  const now = new Date();
  const [waiting, oldest, open] = await Promise.all([
    prisma.attachment.count({
      where: { deletedAt: null, textStatus: 'PENDING', textWaitingSince: { not: null } },
    }),
    prisma.attachment.findFirst({
      where: { deletedAt: null, textStatus: 'PENDING', textWaitingSince: { not: null } },
      orderBy: { textWaitingSince: 'asc' },
      select: { textWaitingSince: true },
    }),
    prisma.extractionOutage.findFirst({ where: { endedAt: null }, orderBy: { startedAt: 'desc' } }),
  ]);
  const readSinceStart =
    open !== null && waiting === 0
      ? await prisma.attachment.count({
          where: {
            mimeType: 'application/pdf',
            textStatus: 'READY',
            textExtractedAt: { gte: open.startedAt },
          },
        })
      : 0;
  const decision = decideOutage(
    {
      waiting,
      oldestWaitingSince: oldest?.textWaitingSince ?? null,
      open:
        open === null
          ? null
          : {
              announced: open.announcedAt !== null,
              givenUp: open.givenUp,
              givenUpAnnounced: open.givenUpAnnounced,
            },
      readSinceStart,
    },
    now,
  );

  const announcesOutage = decision.messages.some((message) => message.kind === 'outage');
  if (decision.action === 'open') {
    await prisma.extractionOutage.create({
      data: { startedAt: oldest?.textWaitingSince ?? now, announcedAt: now },
    });
  } else if (open !== null && decision.action !== 'none') {
    await prisma.extractionOutage.update({
      where: { id: open.id },
      data: {
        givenUpAnnounced: open.givenUp,
        ...(announcesOutage ? { announcedAt: now } : {}),
        ...(decision.action === 'close' ? { endedAt: now } : {}),
      },
    });
  }

  // One line on the lock screen per outage, replaced as it moves on.
  await notifyAdmins(
    context,
    decision.messages.map((message) => ({
      kind: 'EXTRACTION',
      message: `extraction.${message.kind}`,
      model: null,
      count: message.count,
      costMicroUsd: null,
      tag: 'extraction-outage',
      path: '/admin',
    })),
  );
}
