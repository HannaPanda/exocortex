import { z } from 'zod';

import {
  idSchema,
  type TranscriptionErrorCode,
  type TranscriptionRecord,
  transcriptionRecordSchema,
  type TranscriptionStatusResponse,
  transcriptionStatusResponseSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Voice messages (issue #211, ADR-136), as far as an agent reaches them.
 *
 * Reading is on both surfaces: whether voice messages work for the person in
 * a workspace, why not, what their consent covers and how their recent ones
 * ended, so a run can answer "why did my voice message not arrive". What is
 * said is never in any answer; neither is the audio.
 *
 * Nothing here consents, withdraws, switches voice messages on or sends
 * audio: consent is the person's at the browser (the API refuses every token
 * with `transcription_consent_browser_only`), switching them on is a
 * workspace owner's or an admin's setting, and an agent has text.
 */

const REASONS: Record<TranscriptionErrorCode, string> = {
  disabled: 'auf diesem Server ausgeschaltet',
  unavailable:
    'im Arbeitsbereich nicht eingeschaltet, und die Person hat keine eigene Verbindung dafür',
  consent_required: 'keine (aktuelle) Einwilligung der Person',
  too_long: 'zu lang',
  too_large: 'zu groß',
  unsupported_format: 'kein lesbares Audioformat',
  empty: 'keine Worte gehört',
  connection_refused: 'die zahlende Verbindung nimmt nichts an',
  own_key_required:
    'der Schlüssel der Installation darf hier nicht zahlen, und es gibt keinen eigenen (Einstellungen, KI-Anbieter, oder Arbeitsbereich-Einstellungen, KI)',
  key_unreadable: 'der Schlüssel der Verbindung lässt sich nicht lesen',
  provider_failed: 'der Anbieter hat mit einem Fehler geantwortet',
  timed_out: 'der Anbieter hat nicht rechtzeitig geantwortet',
  download_failed: 'Telegram hat die Datei nicht herausgegeben',
  abandoned: 'die Anfrage war weg, bevor der Worker sie erreichte',
};

function describeRecord(record: TranscriptionRecord): string {
  const length =
    record.durationSeconds === null ? '' : `${String(Math.round(record.durationSeconds))} s, `;
  const outcome =
    record.status === 'completed'
      ? 'umgeschrieben'
      : record.status === 'pending'
        ? 'läuft noch'
        : `nicht umgeschrieben (${record.errorCode ?? 'unbekannt'}: ${
            record.errorCode === null ? '' : REASONS[record.errorCode]
          })`;
  return `${record.createdAt} ${record.source}, ${length}${outcome}${
    record.audioStored ? ', Ton noch gespeichert' : ''
  }`;
}

function describe(status: TranscriptionStatusResponse): string {
  const lines = [
    status.allowed
      ? 'Sprachnachrichten sind auf diesem Server erlaubt.'
      : 'Sprachnachrichten sind auf diesem Server ausgeschaltet.',
    `Der Ton ginge an ${status.terms.provider}, Modell ${status.terms.model}, ${
      status.terms.noRetention
        ? 'ohne Speicherung beim Anbieter'
        : 'ohne Zusage, dass der Anbieter nichts speichert'
    }.`,
    status.consent === null
      ? 'Die Person hat nicht eingewilligt (nur sie selbst kann das, im Browser).'
      : status.consentCurrent
        ? `Einwilligung seit ${status.consent.grantedAt}, sie deckt die heutigen Bedingungen.`
        : `Einwilligung vom ${status.consent.grantedAt} gilt für ${status.consent.model} und deckt die heutigen Bedingungen nicht mehr; die Person muss im Browser neu einwilligen.`,
  ];
  if (status.workspace !== null) {
    lines.push(
      status.workspace.ready
        ? `Im Arbeitsbereich ${status.workspace.id} würde eine Sprachnachricht jetzt umgeschrieben (zahlt: ${status.workspace.payer.scope ?? '?'}).`
        : `Im Arbeitsbereich ${status.workspace.id} nicht möglich: ${
            status.workspace.blockedBy === null ? '?' : REASONS[status.workspace.blockedBy]
          }.`,
    );
  }
  lines.push(
    `Grenzen: ${String(Math.round(status.limits.maxSeconds / 60))} Minuten, ${String(
      Math.round(status.limits.maxBytes / 1024 / 1024),
    )} MB.`,
  );
  if (status.recent.length > 0) {
    lines.push('Zuletzt:', ...status.recent.map((record) => `- ${describeRecord(record)}`));
  }
  return lines.join('\n');
}

export const transcriptionStatusTool: AnyToolDefinition = defineTool({
  name: 'exo_transcription_status',
  description:
    'Zeigt, ob Sprachnachrichten (Browser und Telegram) für die eigene Person funktionieren: ' +
    'ob der Server sie erlaubt, wohin der Ton ginge (Anbieter, Modell, Speicherung), ob die ' +
    'Einwilligung die heutigen Bedingungen deckt, mit workspaceId auch ob dort jemand zahlt, und ' +
    'wie die letzten Sprachnachrichten ausgingen. Nennt nie, was gesagt wurde. Einwilligen kann ' +
    'nur die Person selbst im Browser.',
  inputSchema: z.object({ workspaceId: idSchema.optional() }),
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: '/api/me/transcription',
      ...(input.workspaceId === undefined ? {} : { query: { workspaceId: input.workspaceId } }),
      responseSchema: transcriptionStatusResponseSchema,
    });
    return { text: describe(result), data: result };
  },
});

export const transcriptionGetTool: AnyToolDefinition = defineTool({
  name: 'exo_transcription_get',
  description:
    'Liest eine eigene Sprachnachricht: Quelle, Länge, Ausgang mit Fehlercode, ob der Ton noch ' +
    'gespeichert ist (normal: nein) und den abrechnenden KI-Lauf. Nie den Text.',
  inputSchema: z.object({ transcriptionId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: `/api/ai/transcriptions/${encodeURIComponent(input.transcriptionId)}`,
      responseSchema: transcriptionRecordSchema,
    });
    return { text: describeRecord(result), data: result };
  },
});

export const TRANSCRIPTION_TOOLS: readonly AnyToolDefinition[] = [
  transcriptionStatusTool,
  transcriptionGetTool,
];
