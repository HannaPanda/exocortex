import {
  type QUEUE_NAMES,
  TRANSCRIPTION_MAX_BYTES,
  type TranscriptionResult,
} from '@exocortex/contracts';
import { type JobContext } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { settleTranscription, transcribe, type TranscriptionDependencies } from './transcribe';

/**
 * A voice message from the browser (issue #211, ADR-136): the API stored the
 * audio as one object and queued the row's id. Read once, transcribed, and
 * deleted, whatever the call answered; a deletion that fails leaves the key
 * on the row, so the minute sweep tries again.
 */

export interface TranscriptionProcessorDependencies extends TranscriptionDependencies {
  storage: ObjectStorage;
}

async function readAudio(storage: ObjectStorage, key: string): Promise<Buffer | null> {
  try {
    const stream = await storage.getObject({ key });
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of stream) {
      const buffer = chunk as Buffer;
      total += buffer.byteLength;
      // The API refused anything larger; an object that grew is not this one.
      if (total > TRANSCRIPTION_MAX_BYTES + 1) return null;
      chunks.push(buffer);
    }
    return Buffer.concat(chunks);
  } catch {
    return null;
  }
}

/** Deletes the audio and forgets its key; the key stays when the deletion failed. */
export async function deleteTranscriptionAudio(
  dependencies: Pick<TranscriptionProcessorDependencies, 'prisma' | 'storage' | 'logger'>,
  row: { id: string; storageKey: string },
): Promise<boolean> {
  try {
    await dependencies.storage.deleteObject({ key: row.storageKey });
  } catch (error: unknown) {
    dependencies.logger.error('Could not delete the audio of a voice message', error, {
      transcriptionId: row.id,
    });
    return false;
  }
  await dependencies.prisma.transcription.updateMany({
    where: { id: row.id, storageKey: row.storageKey },
    data: { storageKey: null },
  });
  return true;
}

export function createTranscriptionProcessor(dependencies: TranscriptionProcessorDependencies) {
  return async ({
    payload,
  }: JobContext<typeof QUEUE_NAMES.transcription>): Promise<TranscriptionResult> => {
    const row = await dependencies.prisma.transcription.findUnique({
      where: { id: payload.transcriptionId },
    });
    if (row === null) return { outcome: 'failed', code: 'abandoned' };
    if (row.storageKey === null || row.status !== 'PENDING') {
      // Already settled (a second delivery of the job) or swept: never a second call.
      if (row.status === 'PENDING') {
        await settleTranscription(dependencies.prisma, row.id, {
          status: 'FAILED',
          errorCode: 'abandoned',
          finishedAt: new Date(),
        });
      }
      return { outcome: 'failed', code: 'abandoned' };
    }
    const stored = { id: row.id, storageKey: row.storageKey };
    try {
      const audio = await readAudio(dependencies.storage, row.storageKey);
      if (audio === null) {
        await settleTranscription(dependencies.prisma, row.id, {
          status: 'FAILED',
          errorCode: 'abandoned',
          finishedAt: new Date(),
        });
        return { outcome: 'failed', code: 'abandoned' };
      }
      return await transcribe(dependencies, {
        transcriptionId: row.id,
        userId: row.userId,
        workspaceId: row.workspaceId,
        audio,
        declaredSeconds: row.durationSeconds,
        correlationId: payload.correlationId,
      });
    } finally {
      await deleteTranscriptionAudio(dependencies, stored);
    }
  };
}
