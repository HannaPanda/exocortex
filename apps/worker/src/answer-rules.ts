import { type AiMessage, type Locale } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { resolveLocale } from '@exocortex/i18n';

/*
 * The two built-in rules about the answer itself rather than about the
 * workspace: what the chat can show (a part of the system prompt) and which
 * language to write in (a note of its own, see below).
 */

/**
 * Tells the model exactly what the chat can display, and nothing more
 * (issue #21). This lists precisely the node/mark vocabulary
 * `apps/web/src/components/ai/chat-markdown.tsx` renders (via
 * `pruneForChat` in `packages/editor/src/markdown/chat-render.ts`): naming
 * more here than the surface actually shows would just trade raw asterisks
 * for raw pipes.
 *
 * Deliberately part of the built-in prompt, not of the admin-configured
 * `ai.systemPrompt`: it describes what this build of the product does, not a
 * workspace's own instructions.
 */
export const CHAT_FORMATTING_SECTION = [
  '## Antwortformat im Chat',
  'Antworten in diesem Chat werden als Markdown dargestellt, nicht nur als Klartext. ' +
    'Nutzbar sind: Absätze, **fett** und *kursiv*, `Inline-Code`, Codeblöcke mit ' +
    'Sprachangabe (werden farbig hervorgehoben wie im Editor), Aufzählungen und ' +
    'nummerierte Listen, kleine Überschriften, Links (Adressen im Netz öffnen extern), ' +
    'Zitate mit `>` und Tabellen.',
  // Issue #310: the tools that create or write a page hand back this link
  // ready made, and the chat opens it inside the application.
  'Nennst du eine Seite, die du angelegt, geschrieben oder gelesen hast, dann als Link ' +
    '`[Titel](/arbeitsbereich/<workspaceId>/seite/<documentId>)`: der Chat öffnet ihn in ' +
    'eXocortex. Die Werkzeuge, die eine Seite anlegen oder schreiben, nennen diesen Link ' +
    'fertig; übernimm ihn unverändert, statt ihn selbst zusammenzusetzen.',
  'Nicht dargestellt werden Bilder, Kästchen von Aufgabenlisten, Farbmarkierung, ' +
    'Unterstreichung, Spaltenlayout, eingebettete Datenbanken und rohes HTML. Verwende ' +
    'diese hier nicht. Verweise der Form `[[Seite]]` bleiben im Chat reiner Text und ' +
    'werden nicht anklickbar; für eine Seite nimm den Link oben.',
].join('\n');

/** A script the person's message is written in, as far as letters can tell. */
export type MessageWriting =
  { kind: 'language'; language: string } | { kind: 'script'; script: 'kyrillisch' | 'arabisch' };

/**
 * Scripts that name their language outright, and two that do not. Kana is
 * checked before Han, because Japanese is written in both and Chinese in Han
 * alone.
 */
const SCRIPTS: readonly { pattern: RegExp; writing: MessageWriting }[] = [
  {
    pattern: /[\p{Script=Hiragana}\p{Script=Katakana}]/gu,
    writing: { kind: 'language', language: 'ja' },
  },
  { pattern: /\p{Script=Hangul}/gu, writing: { kind: 'language', language: 'ko' } },
  { pattern: /\p{Script=Han}/gu, writing: { kind: 'language', language: 'zh' } },
  { pattern: /\p{Script=Greek}/gu, writing: { kind: 'language', language: 'el' } },
  { pattern: /\p{Script=Thai}/gu, writing: { kind: 'language', language: 'th' } },
  { pattern: /\p{Script=Hebrew}/gu, writing: { kind: 'language', language: 'he' } },
  { pattern: /\p{Script=Cyrillic}/gu, writing: { kind: 'script', script: 'kyrillisch' } },
  { pattern: /\p{Script=Arabic}/gu, writing: { kind: 'script', script: 'arabisch' } },
];

/** Below this share of the letters, other-script letters are a quoted name, not the message's language. */
const SCRIPT_SHARE = 0.3;
const SCRIPT_MIN_LETTERS = 4;

function count(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

/**
 * The script a message is written in, when it is not the Latin one.
 *
 * Only letters count, and addresses and code spans are left out first, so a
 * link or an identifier does not outvote the question. A Latin-script message
 * answers `null`: telling French from German is the model's job and it does
 * it well, while a Japanese question about German pages is exactly where it
 * went wrong (issue #215). Han counts as Japanese once kana appears beside it.
 */
export function detectMessageWriting(text: string): MessageWriting | null {
  const prose = text.replace(/https?:\/\/\S+/g, ' ').replace(/`[^`]*`/g, ' ');
  const letters = count(prose, /\p{L}/gu);
  const counts = SCRIPTS.map((entry) => count(prose, entry.pattern));
  const kana = counts[0] ?? 0;
  const foreign = counts.reduce((sum, value) => sum + value, 0);
  if (foreign < SCRIPT_MIN_LETTERS || foreign < letters * SCRIPT_SHARE) return null;
  if (kana > 0) return SCRIPTS[0]?.writing ?? null;
  let best = 0;
  for (let index = 1; index < counts.length; index += 1) {
    if ((counts[index] ?? 0) > (counts[best] ?? 0)) best = index;
  }
  return SCRIPTS[best]?.writing ?? null;
}

function languageName(code: string): string {
  return new Intl.DisplayNames('de', { type: 'language' }).of(code) ?? code;
}

/** The sentence naming what the latest message is written in, or `null` for a Latin-script one. */
function writingLine(writing: MessageWriting | null): string | null {
  if (writing === null) return null;
  const unless = 'außer sie bittet ausdrücklich um eine andere Sprache.';
  if (writing.kind === 'script') {
    return (
      `Die letzte Nachricht der Person ist in ${writing.script}er Schrift geschrieben. ` +
      `Antworte in ihrer Sprache und nicht auf Deutsch, ${unless}`
    );
  }
  const name = languageName(writing.language);
  return (
    `Die letzte Nachricht der Person ist auf ${name} geschrieben. Antworte auf ${name}, ` +
    `auch wenn alles, was du liest, deutsch ist, ${unless}`
  );
}

/**
 * Which language the answer is written in (issue #215).
 *
 * Everything else the model reads here, the system prompt, the rule pages,
 * the tool descriptions and most tool results, is German, and without a word
 * on it the default model answered a Japanese question in German from its
 * very first sentence. The person's latest message decides, not the
 * interface language (ADR-062: text for a person follows the person, and a
 * question asked in Japanese is a clearer signal than a setting chosen months
 * ago); an explicit request outranks both. The interface language is only the
 * last fallback, for a conversation whose messages carry no language at all
 * (a bare link, a picture), named as a language rather than a code.
 *
 * The general rule alone moved too little. What moved the model was naming
 * the language the message is written in, which letters can tell reliably for
 * every script but the Latin one, and saying it last before the conversation.
 */
export function formatReplyLanguageSection(
  interfaceLocale: Locale,
  latestMessage: string | null,
): string {
  const detected = writingLine(latestMessage === null ? null : detectMessageWriting(latestMessage));
  return [
    '## Antwortsprache',
    'Antworte in der Sprache der letzten Nachricht der Person, nicht in der Sprache dieser ' +
      'Anweisungen, der Regelseiten, der Seiten oder der Werkzeugergebnisse. Fragt sie auf ' +
      'Japanisch, antwortest du auf Japanisch; wechselt sie die Sprache, wechselst du mit.',
    'Hat sie ausdrücklich um eine Sprache gebeten (etwa „antworte auf Englisch“), gilt diese, ' +
      'bis sie etwas anderes sagt.',
    'Hat die letzte Nachricht keine erkennbare Sprache (nur ein Link, ein Bild, ein Name), ' +
      'nimm die Sprache ihrer Nachrichten davor; gibt es keine, ihre Oberflächensprache: ' +
      `${languageName(interfaceLocale)}.`,
    'Das gilt für deine Antwort im Chat. Was du in eine Seite schreibst, richtet sich nach dem ' +
      'Auftrag und nach der Sprache der Seite.',
    ...(detected === null ? [] : ['', detected]),
  ].join('\n');
}

/** The text of the person's latest message, or `null` when the run has none. */
function latestPersonText(conversation: readonly AiMessage[]): string | null {
  const latest = conversation.findLast((message) => message.role === 'user');
  return latest === undefined ? null : latest.content;
}

/**
 * The reply language rule as a system message of its own, for a run with a
 * conversation. It goes after every other note and right before the
 * conversation, because a rule buried above the tool offer lost to it.
 */
export async function replyLanguageMessage(input: {
  prisma: PrismaClient;
  userId: string;
  conversation: readonly AiMessage[];
}): Promise<AiMessage> {
  const person = await input.prisma.user.findUnique({
    where: { id: input.userId },
    select: { locale: true },
  });
  return {
    role: 'system',
    content: formatReplyLanguageSection(
      resolveLocale({ preference: person?.locale ?? null }),
      latestPersonText(input.conversation),
    ),
  };
}
