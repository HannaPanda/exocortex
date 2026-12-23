import { z } from 'zod';

import {
  idSchema,
  type SpeechBlock,
  type SpeechServerKey,
  speechServerKeySchema,
  type SpeechStatus,
  speechStatusSchema,
  speechTelegramSchema,
  speechVoiceIdSchema,
  speechVoicesResponseSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Reading answers out (issue #436, ADR-143), as far as an agent reaches it.
 *
 * Whether it works, why not, which voices there are and whether the server
 * has a key are on both surfaces. Choosing a voice and when Telegram speaks
 * is MCP only: `always` spends characters on every answer, and the API
 * refuses it from a run (`speech_from_run`). Nothing here consents, makes a
 * sound or takes a key: consent is the person's at the browser, an agent has
 * the text, and a key never goes through a model.
 */

const REASONS: Record<SpeechBlock, string> = {
  disabled: 'auf diesem Server ausgeschaltet (Einstellung „Vorlesen erlauben“)',
  unavailable: 'kein Schlüssel: weder eine eigene ElevenLabs-Verbindung noch einer des Servers',
  own_key_required:
    'der Schlüssel des Servers darf hier nicht zahlen, und die Person hat keine eigene ElevenLabs-Verbindung',
  provider_not_allowed: 'die Person oder der Arbeitsbereich erlaubt ElevenLabs nicht',
  connection_refused: 'die eigene Verbindung ist abgeschaltet, oder es gibt mehrere',
  consent_required: 'die Person hat nicht (oder nicht für diese Bedingungen) eingewilligt',
};

const TELEGRAM = {
  off: 'nie',
  on_voice: 'wenn die Person selbst gesprochen hat',
  always: 'immer',
} as const;

function describe(status: SpeechStatus): string {
  const lines = [
    status.blockedBy === null
      ? 'Vorlesen geht.'
      : `Vorlesen geht nicht: ${REASONS[status.blockedBy]}.`,
  ];
  if (status.terms !== null) {
    lines.push(
      `Der Text ginge an ElevenLabs, Modell ${status.terms.model}, über ${
        status.terms.account === 'SYSTEM' ? 'das Konto des Servers' : 'das eigene Konto'
      }.`,
    );
  }
  lines.push(
    status.consent === null
      ? 'Keine Einwilligung (nur die Person selbst kann sie geben, im Browser).'
      : `Einwilligung seit ${status.consent.grantedAt} für ${status.consent.model}.`,
    `Stimme: ${status.voice?.name ?? `${status.defaultVoice.name} (Standard)`}.`,
    `Sprachnachricht in Telegram: ${TELEGRAM[status.telegram]}.`,
  );
  return lines.join('\n');
}

const speechStatusTool = defineTool({
  name: 'exo_speech_status',
  description:
    'Zeigt, ob sich die eigene Person KI-Antworten vorlesen lassen kann (Chat, App, Telegram) ' +
    'und wenn nicht, warum: ausgeschaltet, kein Schlüssel, keine Einwilligung. Nennt Modell, ' +
    'Konto, Stimme und wann Telegram eine Sprachnachricht schickt. Einwilligen kann nur die ' +
    'Person selbst im Browser.',
  inputSchema: z.object({
    workspaceId: idSchema
      .optional()
      .describe('Prüft auch, ob dieser Arbeitsbereich ElevenLabs erlaubt'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: '/api/me/speech',
      ...(input.workspaceId === undefined ? {} : { query: { workspaceId: input.workspaceId } }),
      responseSchema: speechStatusSchema,
    });
    return { text: describe(result), data: result };
  },
});

const speechVoicesTool = defineTool({
  name: 'exo_speech_voices',
  description:
    'Listet die Stimmen, mit denen Antworten vorgelesen werden können: Kennung, Name und ' +
    'Sprache. Sie kommen aus dem ElevenLabs-Konto, das für die Person zahlt.',
  inputSchema: z.object({}),
  // Names of voices from ElevenLabs' shared library are a stranger's words.
  untrustedOutput: 'external-mcp',
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: false,
  async execute(client) {
    const result = await client.request({
      method: 'GET',
      path: '/api/me/speech/voices',
      responseSchema: speechVoicesResponseSchema,
    });
    return {
      text: [
        `${String(result.voices.length)} Stimmen:`,
        ...result.voices.map(
          (voice) => `- ${voice.name} (${voice.id})${voice.language ? `, ${voice.language}` : ''}`,
        ),
      ].join('\n'),
      data: result,
    };
  },
});

const speechSetTool = defineTool({
  name: 'exo_speech_set',
  description:
    'Stellt für die eigene Person ein, mit welcher Stimme Antworten vorgelesen werden (voiceId ' +
    'aus exo_speech_voices, null für die Standardstimme) und wann eine Antwort in Telegram ' +
    'zusätzlich als Sprachnachricht kommt: off (nie), on_voice (wenn die Person selbst ' +
    'gesprochen hat) oder always. Eine Einwilligung gibt das nicht.',
  inputSchema: z.object({
    voiceId: speechVoiceIdSchema.nullable().optional(),
    telegram: speechTelegramSchema.optional(),
  }),
  surfaces: ['mcp'],
  domain: 'chats',
  mutating: true,
  target: () => 'me:speech',
  async execute(client, input) {
    const result = await client.request({
      method: 'PATCH',
      path: '/api/me/speech',
      body: input,
      responseSchema: speechStatusSchema,
    });
    return { text: `Gespeichert.\n${describe(result)}`, data: result };
  },
});

function describeKey(key: SpeechServerKey): string {
  return key.configured
    ? `Der Server hat einen ElevenLabs-Schlüssel, er endet auf …${key.hint} (Stand ${
        key.updatedAt ?? '?'
      }, zuletzt benutzt ${key.lastUsedAt ?? 'nie'}).`
    : 'Der Server hat keinen ElevenLabs-Schlüssel; vorlesen lassen können sich nur Personen mit eigener Verbindung.';
}

const speechServerKeyTool = defineTool({
  name: 'exo_speech_server_key',
  description:
    'Zeigt, ob für alle Mitglieder ein ElevenLabs-Schlüssel zum Vorlesen auf dem Server ' +
    'hinterlegt ist: die letzten vier Zeichen, wann er gespeichert und wann er zuletzt benutzt ' +
    'wurde, nie den Schlüssel. Eintragen und entfernen geht unter Verwaltung, KI-Modelle. ' +
    'Braucht globale Administratorrechte.',
  inputSchema: z.object({}),
  surfaces: ['mcp', 'ai'],
  domain: 'admin',
  mutating: false,
  async execute(client) {
    const result = await client.request({
      method: 'GET',
      path: '/api/admin/speech-key',
      responseSchema: speechServerKeySchema,
    });
    return { text: describeKey(result), data: result };
  },
});

export const SPEECH_TOOLS: readonly AnyToolDefinition[] = [
  speechStatusTool,
  speechVoicesTool,
  speechSetTool,
  speechServerKeyTool,
];
