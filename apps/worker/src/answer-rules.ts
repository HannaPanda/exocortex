import { type Locale } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { resolveLocale } from '@exocortex/i18n';

/*
 * The two parts of the built-in system prompt that are about the answer
 * itself rather than about the workspace: what the chat can show, and which
 * language to write in. `buildSystemPrompt` places them; they live here so the
 * prompt builder stays within its size budget.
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

/**
 * Which language the answer is written in (issue #215).
 *
 * Everything else in this prompt, the rule pages and most tool answers are
 * German, and without a word on it a model answered a Japanese question in
 * German. The person's latest message decides, not the interface language
 * (ADR-062: text for a person follows the person, and a question asked in
 * French is a clearer signal than a setting chosen months ago); an explicit
 * request outranks both. The interface language is only the last fallback,
 * for a conversation whose messages carry no language at all (a bare link, a
 * picture), named as a language rather than a code so the model need not
 * decode it. Pure formatting, so the unit test can read it whole.
 */
export function formatReplyLanguageSection(interfaceLocale: Locale): string {
  const language =
    new Intl.DisplayNames('de', { type: 'language' }).of(interfaceLocale) ?? interfaceLocale;
  return [
    '## Antwortsprache',
    'Antworte in der Sprache der letzten Nachricht der Person, nicht in der Sprache dieser ' +
      'Anweisungen, der Regelseiten, der Seiten oder der Werkzeugergebnisse. Fragt sie auf ' +
      'Japanisch, antwortest du auf Japanisch; wechselt sie die Sprache, wechselst du mit.',
    'Hat sie ausdrücklich um eine Sprache gebeten (etwa „antworte auf Englisch“), gilt diese, ' +
      'bis sie etwas anderes sagt.',
    'Hat die letzte Nachricht keine erkennbare Sprache (nur ein Link, ein Bild, ein Name), ' +
      `nimm die Sprache ihrer Nachrichten davor; gibt es keine, ihre Oberflächensprache: ${language}.`,
    'Das gilt für deine Antwort im Chat. Was du in eine Seite schreibst, richtet sich nach dem ' +
      'Auftrag und nach der Sprache der Seite.',
  ].join('\n');
}

/** The reply language rule for this person: their interface language as its last fallback. */
export async function loadReplyLanguageSection(
  prisma: PrismaClient,
  userId: string,
): Promise<string> {
  const person = await prisma.user.findUnique({ where: { id: userId }, select: { locale: true } });
  return formatReplyLanguageSection(resolveLocale({ preference: person?.locale ?? null }));
}
