import { z } from 'zod';

import {
  idSchema,
  pushDeviceListResponseSchema,
  pushNotificationKindSchema,
  selfNoticeRequestSchema,
  selfNoticeResponseSchema,
  selfNoticeStatusResponseSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Push notifications, from an agent's side (issue #30, ADR-048).
 *
 * Four tools, and registering a device is deliberately not one of them,
 * because a subscription is minted by a browser's own push service and an
 * agent has none. Everything an agent can sensibly do with somebody's devices
 * -- see them, silence one, reach them -- is here.
 */

const removedResponseSchema = z.object({ removed: z.literal(true) });

export const pushDevicesTool: AnyToolDefinition = defineTool({
  name: 'exo_push_devices',
  description:
    'Listet die Geräte, auf denen dieses Konto Push-Benachrichtigungen empfangen kann, mit dem ' +
    'Namen, dem Push-Dienst dahinter, den zugelassenen Arten (Termine, Kommentare, Agenten) und ' +
    'wann zuletzt etwas ankam. Vor exo_push_send nützlich: hört kein Gerät auf "AGENT", kommt ' +
    'eine Nachricht höchstens im Telegram-Chat an. Angemeldet wird ein Gerät nur im Browser, unter Einstellungen → ' +
    'Verbindungen; ein Abonnement kommt vom Push-Dienst des Browsers und lässt sich von außen ' +
    'nicht erzeugen.',
  inputSchema: z.object({}),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: false,
  async execute(client) {
    const result = await client.request({
      method: 'GET',
      path: '/api/me/push/devices',
      responseSchema: pushDeviceListResponseSchema,
    });

    if (!result.configured) {
      return {
        text:
          'Diese Installation verschickt keine Push-Benachrichtigungen: es ist kein ' +
          'VAPID-Schlüsselpaar konfiguriert.',
        data: result,
      };
    }
    if (result.devices.length === 0) {
      return {
        text:
          'Kein Gerät angemeldet. Im Browser unter Einstellungen → Verbindungen lässt sich das ' +
          'aktuelle Gerät anmelden.',
        data: result,
      };
    }

    const lines = result.devices.map((device) => {
      const kinds = device.kinds.length === 0 ? 'nichts' : device.kinds.join(', ');
      const last =
        device.lastDeliveredAt === null
          ? 'noch nichts zugestellt'
          : `zuletzt ${device.lastDeliveredAt}`;
      return `- ${device.label} (${device.id}, ${device.service}): ${kinds} · ${last}`;
    });
    return {
      text: `${result.devices.length} Gerät(e):\n${lines.join('\n')}`,
      data: result,
    };
  },
});

export const pushDeviceUpdateTool: AnyToolDefinition = defineTool({
  name: 'exo_push_device_update',
  description:
    'Ändert, was ein angemeldetes Gerät hören soll, oder benennt es um. "kinds" ersetzt die ' +
    'Liste vollständig; eine leere Liste lässt das Gerät angemeldet, aber still. Die möglichen ' +
    'Arten sind CALENDAR (kurz vor einem Termin), COMMENT (Kommentar an einer eigenen ' +
    'Seite oder Antwort im eigenen Gesprächsfaden), AGENT (was exo_push_send schickt), ' +
    'MEMBER_MESSAGE (eine kurze Nachricht von einer Person, mit der man zusammenarbeitet, über ' +
    'exo_member_message_send; auf jedem Gerät zunächst an), INVITATION (jemand lädt dich in ' +
    'einen Arbeitsbereich ein; zunächst an) und ' +
    'AI_RUN (eine eigene KI-Chat-Antwort ist nach mindestens 20 Sekunden fertig, ' +
    'fehlgeschlagen oder endet mit einer Rückfrage; nennt nur den Chat, nicht die Antwort, und ' +
    'bleibt still, solange eXocortex auf dem Gerät sichtbar offen ist) sowie, nur für Admins, ' +
    'EXTRACTION (die Texterkennung für PDFs ist gestört, läuft wieder oder hat eine PDF nach ' +
    '24 Stunden aufgegeben; nur Anzahlen, nie eine Datei), SUBSCRIPTION_FALLBACK (abends: ' +
    'Antworten, die statt über das Abo über OpenRouter liefen, mit geschätzten Kosten), ' +
    'MODEL_NOT_COVERED (das Abo deckt ein Modell nicht ab, einmal je Modell und Tag), ' +
    'MODEL_UNAVAILABLE (für ein Modell ist kein Anbieter mehr erreichbar, einmal bis es wieder ' +
    'antwortet) und MEMORY_JOB (abends: gescheiterte Gedächtnis-Jobs). Geräte, die vor AI_RUN ' +
    'Art angemeldet wurden, haben sie nicht und bekommen sie nur, wenn man sie einschaltet. ' +
    'Die Geräte-Kennung steht in exo_push_devices.',
  inputSchema: z.object({
    deviceId: idSchema,
    label: z.string().trim().min(1).max(120).optional(),
    kinds: z.array(pushNotificationKindSchema).optional(),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: true,
  target: (input) => `push-device:${input.deviceId}`,
  async execute(client, input) {
    const { deviceId, ...body } = input;
    const result = await client.request({
      method: 'PATCH',
      path: `/api/me/push/devices/${deviceId}`,
      body,
      responseSchema: z.object({
        id: idSchema,
        label: z.string(),
        kinds: z.array(pushNotificationKindSchema),
      }),
    });
    const kinds = result.kinds.length === 0 ? 'nichts mehr' : result.kinds.join(', ');
    return { text: `"${result.label}" hört jetzt auf: ${kinds}.`, data: result };
  },
});

export const pushDeviceRemoveTool: AnyToolDefinition = defineTool({
  name: 'exo_push_device_remove',
  description:
    'Meldet ein Gerät ab. Gedacht für ein Gerät, das es nicht mehr gibt: ein verlorenes Handy ' +
    'oder ein Browserprofil, das gelöscht wurde. Das Gerät selbst merkt davon nichts, es bekommt ' +
    'nur nichts mehr; anmelden kann es sich nur wieder im Browser. Willst du nur Ruhe, ist ' +
    'exo_push_device_update mit einer leeren Liste das mildere Mittel.',
  inputSchema: z.object({ deviceId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: true,
  target: (input) => `push-device:${input.deviceId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'DELETE',
      path: `/api/me/push/devices/${input.deviceId}`,
      responseSchema: removedResponseSchema,
    });
    return { text: 'Das Gerät ist abgemeldet.', data: result };
  },
});

/**
 * A message to oneself on every channel the person chose for it (issue #211,
 * ADR-135 addendum): the devices that hear `AGENT` and, while its Telegram
 * pair is on, the linked chat. The name stayed when the route moved from
 * `/api/me/push/send` to `/api/me/notify`, because agents and their notes
 * call it by that name, and a renamed tool is a missing one for every client
 * that kept the old list.
 */
export const pushSendTool: AnyToolDefinition = defineTool({
  name: 'exo_push_send',
  description:
    'Schickt dir selbst eine Nachricht auf deine eigenen Kanäle: auf die Geräte, die ' +
    'Agenten-Nachrichten (AGENT) hören, und in deinen verknüpften Telegram-Chat, solange ' +
    '„Nachrichten von Agenten“ dort an ist (ab Werk an). Ein kurzer Titel, Text bis 2000 ' +
    'Zeichen (eine Push-Nachricht zeigt den Anfang, Telegram alles, als Klartext) und ' +
    'wahlweise eine Adresse innerhalb dieser Installation. Dafür gedacht, dass ein Agent von ' +
    'sich aus Bescheid gibt, wenn gerade niemand hinschaut: ein langer Lauf ist fertig, etwas ' +
    'ist schiefgegangen, eine Frage blockiert. Nur an dich, nie an jemand anderen; höchstens ' +
    '30 Nachrichten je Stunde und Zugang. Die Antwort zählt je Kanal, wohin es ging; null ' +
    'überall heißt, dass niemand zuhört. Ob sie wirklich angekommen ist, sagt danach ' +
    'exo_push_send_status mit der id aus der Antwort.',
  inputSchema: selfNoticeRequestSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: true,
  target: () => 'notify:self',
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: '/api/me/notify',
      body: input,
      responseSchema: selfNoticeResponseSchema,
    });
    if (result.total === 0) {
      return {
        text:
          'Niemand hört zu: kein Gerät hört auf Agenten-Nachrichten und kein Telegram-Chat ' +
          'nimmt sie an. exo_push_devices und exo_notification_preferences zeigen, was ' +
          'eingestellt ist.',
        data: result,
      };
    }
    const parts: string[] = [];
    if (result.channels.PUSH > 0) parts.push(`${result.channels.PUSH} Gerät(e)`);
    if (result.channels.TELEGRAM > 0) parts.push('Telegram');
    return {
      text:
        `Unterwegs an ${parts.join(' und ')} (id ${result.id}). Ob sie angekommen ist, sagt ` +
        'exo_push_send_status.',
      data: result,
    };
  },
});

/**
 * Whether a message to oneself arrived (issue #211): the read half of
 * `exo_push_send`, since counting what was set off says nothing about what
 * got there. Per device and chat, and as a whole.
 */
export const pushSendStatusTool: AnyToolDefinition = defineTool({
  name: 'exo_push_send_status',
  description:
    'Sagt, ob eine Nachricht aus exo_push_send angekommen ist: je Gerät und für den ' +
    'Telegram-Chat pending (unterwegs), sent (zugestellt), failed (aufgegeben) oder dropped ' +
    '(Ziel weg, etwa ein abgemeldetes Gerät, oder zu spät), mit einem Fehlercode. Dazu der ' +
    'Gesamtzustand: sent, sobald ein Ziel sie hat; pending, solange noch etwas unterwegs ist; ' +
    'failed, wenn nichts ankam und nichts mehr kommt. settled sagt, ob sich die Antwort noch ' +
    'ändern kann. Nur für eigene Nachrichten und etwa einen Tag lang.',
  inputSchema: z.object({ id: idSchema.describe('Die id aus der Antwort von exo_push_send.') }),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: `/api/me/notify/${encodeURIComponent(input.id)}`,
      responseSchema: selfNoticeStatusResponseSchema,
    });
    const { counts } = result;
    const tally = `${counts.sent} zugestellt, ${counts.pending} unterwegs, ${counts.failed} aufgegeben, ${counts.dropped} ausgelassen`;
    const head =
      result.status === 'sent'
        ? 'Angekommen.'
        : result.status === 'pending'
          ? 'Noch unterwegs.'
          : `Nirgends angekommen (${result.error ?? 'undelivered'}).`;
    return { text: `${head} ${tally}.`, data: result };
  },
});

export const PUSH_TOOLS: readonly AnyToolDefinition[] = [
  pushDevicesTool,
  pushDeviceUpdateTool,
  pushDeviceRemoveTool,
  pushSendTool,
  pushSendStatusTool,
];
