import { type TranscriptionGate } from '@exocortex/auth';
import {
  TRANSCRIPTION_MAX_BYTES,
  TRANSCRIPTION_MAX_SECONDS,
  type TranscriptionErrorCode,
  type TranscriptionResult,
} from '@exocortex/contracts';
import { type ChannelBinding, resolveChannelWorkspace } from '@exocortex/database';

import { type InboundContext, reply, settle, type UpdateRow } from './inbound-context';
import { type ChannelTranslator } from './replies';

/**
 * A voice note, an audio file or a round video on Telegram (issue #211,
 * ADR-136): what the person said becomes the text of their message, and the
 * message goes on into the conversation like typed text.
 *
 * Nothing is fetched until it may be used: the deployment takes voice
 * messages, the person consented to the terms in force, a connection may pay
 * in the workspace the message goes to, and Telegram's declared size and
 * length are within the limits. Then the file is fetched, transcribed once
 * and dropped; it is never stored. The bot says what it heard ("Verstanden:
 * …") before the run answers, so the person sees what arrived. A forwarded
 * voice message never gets here: it is somebody else's voice, refused unread.
 */

/** What the channel needs to hear a voice message; built from the worker's transcription parts. */
export interface ChannelVoice {
  gate: (input: { userId: string; workspaceId: string }) => Promise<TranscriptionGate>;
  transcribe: (input: {
    transcriptionId: string;
    userId: string;
    workspaceId: string;
    audio: Uint8Array;
    declaredSeconds: number | null;
    correlationId: string;
  }) => Promise<TranscriptionResult>;
}

/** How much of the transcript the bot repeats back. */
const HEARD_EXCERPT_CHARS = 400;

/** Where the person consents, and reads where the audio goes. */
export function voiceSettingsUrl(appUrl: string): string {
  return `${appUrl.replace(/\/$/, '')}/arbeitsbereich?einstellungen=chat`;
}

/** The sentence for a voice message that became no text. */
export function voiceRefusalText(
  code: TranscriptionErrorCode,
  t: ChannelTranslator,
  appUrl: string,
): string {
  const url = voiceSettingsUrl(appUrl);
  switch (code) {
    case 'consent_required':
      return t('telegram.voice.consentRequired', { url });
    case 'disabled':
      return t('telegram.voice.disabled');
    case 'unavailable':
      return t('telegram.voice.unavailable', { url });
    case 'own_key_required':
      return t('telegram.voice.ownKeyRequired', { url });
    case 'connection_refused':
    case 'key_unreadable':
      return t('telegram.voice.connectionRefused', { url });
    case 'too_long':
      return t('telegram.voice.tooLong', { minutes: Math.floor(TRANSCRIPTION_MAX_SECONDS / 60) });
    case 'too_large':
      return t('telegram.voice.tooLarge');
    case 'unsupported_format':
      return t('telegram.voice.unsupported');
    case 'empty':
      return t('telegram.voice.empty');
    case 'provider_failed':
    case 'timed_out':
    case 'download_failed':
    case 'abandoned':
      return t('telegram.voice.failed');
  }
}

/** The transcript as the bot repeats it: whole when short, cut at a word otherwise. */
export function heardExcerpt(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= HEARD_EXCERPT_CHARS) return flat;
  const cut = flat.slice(0, HEARD_EXCERPT_CHARS);
  const space = cut.lastIndexOf(' ');
  return `${(space > HEARD_EXCERPT_CHARS * 0.6 ? cut.slice(0, space) : cut).trimEnd()} …`;
}

/** Whether Telegram's own figures already put the file over a limit, before it is fetched. */
export function declaredLimitRefusal(
  row: Pick<UpdateRow, 'fileSize' | 'fileDuration'>,
): 'too_large' | 'too_long' | null {
  if (row.fileSize !== null && row.fileSize > TRANSCRIPTION_MAX_BYTES) return 'too_large';
  if (row.fileDuration !== null && row.fileDuration > TRANSCRIPTION_MAX_SECONDS) return 'too_long';
  return null;
}

/** A refused voice message: a receipt row, the message settled, one sentence back. */
async function refuseVoice(
  context: InboundContext,
  row: UpdateRow,
  binding: ChannelBinding,
  input: {
    code: TranscriptionErrorCode;
    workspaceId: string | null;
    transcriptionId: string | null;
    t: ChannelTranslator;
  },
): Promise<void> {
  const now = context.now();
  if (input.transcriptionId !== null) {
    await context.prisma.transcription.updateMany({
      where: { id: input.transcriptionId },
      data: { status: 'FAILED', errorCode: input.code, finishedAt: now },
    });
  } else if (input.workspaceId !== null) {
    await context.prisma.transcription.create({
      data: {
        userId: binding.userId,
        workspaceId: input.workspaceId,
        source: 'TELEGRAM',
        status: 'FAILED',
        errorCode: input.code,
        byteSize: row.fileSize ?? 0,
        durationSeconds: row.fileDuration,
        finishedAt: now,
      },
    });
  }
  await settle(context, [row.id], {
    status: 'IGNORED',
    outcome: `voice_${input.code}`,
    userId: binding.userId,
  });
  await reply(
    context,
    row,
    { userId: binding.userId },
    voiceRefusalText(input.code, input.t, context.dependencies.appUrl),
    'voice',
  );
}

/**
 * Turns a voice row into a text row, or refuses it. Returns the row with the
 * person's words as its text, ready to be posted like a typed message, or
 * `null` when the message was refused and settled here.
 */
export async function hearVoice(
  context: InboundContext,
  row: UpdateRow,
  binding: ChannelBinding,
  t: ChannelTranslator,
): Promise<UpdateRow | null> {
  // Heard before: a repeated job posts what was heard, and pays nothing twice.
  if (row.fileId === null && row.text !== null) return row;

  const workspace = await resolveChannelWorkspace(context.prisma, {
    userId: binding.userId,
    preferredWorkspaceId: binding.workspaceId,
  });
  if (workspace === null) {
    await settle(context, [row.id], {
      status: 'IGNORED',
      outcome: 'no_workspace',
      userId: binding.userId,
    });
    await reply(context, row, { userId: binding.userId }, t('telegram.noWorkspace'));
    return null;
  }
  const refuse = (code: TranscriptionErrorCode, transcriptionId: string | null = null) =>
    refuseVoice(context, row, binding, { code, workspaceId: workspace.id, transcriptionId, t });

  const voice = context.dependencies.voice ?? null;
  const telegram = context.dependencies.telegram ?? null;
  if (voice === null || telegram === null) {
    await refuse('disabled');
    return null;
  }
  // Consent, the switches and who pays, before a single byte is fetched.
  const gate = await voice.gate({ userId: binding.userId, workspaceId: workspace.id });
  if (gate.blockedBy !== null) {
    await refuse(gate.blockedBy);
    return null;
  }
  const declared = declaredLimitRefusal(row);
  if (declared !== null) {
    await refuse(declared);
    return null;
  }
  if (row.fileId === null) {
    await refuse('unsupported_format');
    return null;
  }

  const transcription = await context.prisma.transcription.create({
    data: {
      userId: binding.userId,
      workspaceId: workspace.id,
      source: 'TELEGRAM',
      byteSize: row.fileSize ?? 0,
      durationSeconds: row.fileDuration,
    },
    select: { id: true },
  });
  const downloaded = await telegram.downloadFile({
    fileId: row.fileId,
    maxBytes: TRANSCRIPTION_MAX_BYTES,
  });
  if (!downloaded.ok) {
    context.dependencies.logger.warn('Could not fetch a voice message from Telegram', {
      updateRowId: row.id,
      reason: downloaded.reason,
      detail: downloaded.detail,
    });
    await refuse(
      downloaded.reason === 'too_large' ? 'too_large' : 'download_failed',
      transcription.id,
    );
    return null;
  }
  await context.prisma.transcription.update({
    where: { id: transcription.id },
    data: { byteSize: downloaded.bytes.byteLength },
  });
  // The bytes live in this call and nowhere else; nothing stores them.
  const result = await voice.transcribe({
    transcriptionId: transcription.id,
    userId: binding.userId,
    workspaceId: workspace.id,
    audio: downloaded.bytes,
    declaredSeconds: row.fileDuration,
    correlationId: context.correlationId,
  });
  if (result.outcome === 'failed') {
    // `transcribe` settled the receipt already; the message and the sentence remain.
    await settle(context, [row.id], {
      status: 'IGNORED',
      outcome: `voice_${result.code}`,
      userId: binding.userId,
    });
    await reply(
      context,
      row,
      { userId: binding.userId },
      voiceRefusalText(result.code, t, context.dependencies.appUrl),
      'voice',
    );
    return null;
  }

  const caption = row.text?.trim() ?? '';
  const text = caption.length > 0 ? `${caption}\n\n${result.text}` : result.text;
  const heard = await context.prisma.channelInboundUpdate.update({
    where: { id: row.id },
    // The handle goes with the audio: the row now carries the person's words.
    data: { text, fileId: null },
  });
  await reply(
    context,
    row,
    { userId: binding.userId },
    t('telegram.voice.heard', { text: heardExcerpt(result.text) }),
    'heard',
  );
  return heard;
}
