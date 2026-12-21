import { z } from 'zod';

import {
  type AccentColour,
  type ActiveBlockMarkerSpan,
  type AiModelListResponse,
  aiModelListResponseSchema,
  type ChatScrollMode,
  type CodeLineNumbers,
  KNOWLEDGE_MAP_POINT_COLOURS,
  KNOWLEDGE_MAP_PULSE_COLOURS,
  knowledgeMapAppearancePatchSchema,
  type KnowledgeMapAppearanceResponse,
  knowledgeMapAppearanceResponseSchema,
  LOCALE_ENDONYMS,
  type MotionLevel,
  type OutlinePinnedMode,
  type OutlineTransparency,
  type OverviewBlock,
  type OverviewLayout,
  SPELLCHECK_LANGUAGES,
  SYMBOL_SHORTCUTS,
  type TimeFormat,
  updateUserPreferencesRequestSchema,
  type UserPreferences,
  userPreferencesSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/** `(/)` ✅, `(x)` ❌, … for the descriptions, from the one list (issue #380). */
const SYMBOL_SHORTCUT_LIST = SYMBOL_SHORTCUTS.map((entry) => `${entry.code} ${entry.symbol}`).join(
  ', ',
);

/**
 * The account's personal settings: the interface language (issue #98), how
 * the AI chat scrolls while an answer arrives (issue #282), how a pinned page
 * outline behaves (issue #283), whether the editor marks the block the caret
 * is in (issue #238) and whether only its line (issue #370), the browser's spell check (issue #294), which models the
 * chat's model menu offers (issue #271), which workspace the logo opens
 * (issue #369), and how the knowledge map looks (issue #189).
 *
 * On both agent surfaces like everything a person can set in the browser
 * (ADR-025). An agent answering "stell mir die Oberfläche auf Englisch" needs
 * the setter; one asking why a mail arrived in Polish needs the reader.
 */

function describeLocale(locale: string | null): string {
  if (locale === null) return 'nicht gewählt, die Oberfläche folgt der Sprache des Browsers';
  const name = (LOCALE_ENDONYMS as Record<string, string>)[locale] ?? locale;
  return `${name} (${locale})`;
}

function describeChatScroll(mode: ChatScrollMode): string {
  return mode === 'answerStart'
    ? 'am Antwortanfang bleiben (answerStart): die Frage rückt beim Start einer Antwort einmal nach oben, danach bewegt sich die Ansicht nicht mehr von selbst'
    : 'mitlaufen (follow): die Ansicht folgt der wachsenden Antwort, bis man hochscrollt';
}

function describeOutlinePinned(mode: OutlinePinnedMode): string {
  return mode === 'overlay'
    ? 'über dem Text (overlay): der Text bleibt stehen, die Gliederung liegt darüber und verdeckt ihn, wo der Rand nicht reicht'
    : 'eigene Spalte (column): der Text weicht zur Seite aus und wird nie verdeckt';
}

const TIME_FORMAT_WORDS: Record<TimeFormat, string> = {
  auto: 'wie die Sprache der Oberfläche es schreibt (auto), etwa 14:30 auf Deutsch und 2:30 PM auf Englisch',
  '24h': 'immer 24 Stunden (24h), etwa 14:30',
  '12h': 'immer 12 Stunden (12h), etwa 2:30 PM',
};

function describeChatModels(slugs: readonly string[]): string {
  return slugs.length === 0
    ? 'keine Auswahl, das Menü zeigt alle freigeschalteten Modelle'
    : `${slugs.join(', ')} (dazu immer das Modell des offenen Chats und das Standardmodell; ` +
        'ein Modell, das es im Register nicht mehr gibt, wird übergangen)';
}

/** Every model the chat can offer, and whether this person's menu shows it. */
function renderOfferedModels(registry: AiModelListResponse, chosen: readonly string[]): string {
  const offered = new Set(registry.models.map((model) => model.slug));
  const active = chosen.some((slug) => offered.has(slug)) ? new Set(chosen) : null;
  const lines = registry.models.map((model) => {
    const marks = [
      model.slug === registry.defaultModelSlug ? 'Standard' : null,
      active === null ? null : active.has(model.slug) ? 'im Menü' : 'ausgeblendet',
    ].filter((mark) => mark !== null);
    return `- ${model.slug} (${model.displayName}${marks.length === 0 ? '' : `; ${marks.join(', ')}`})`;
  });
  return lines.length === 0
    ? 'Im Modellregister ist kein Modell freigeschaltet.'
    : ['Freigeschaltete Modelle, die chatModels nennen kann:', ...lines].join('\n');
}

const TRANSPARENCY_WORDS: Record<OutlineTransparency, string> = {
  none: 'deckend (none)',
  light: 'leicht durchscheinend (light)',
  strong: 'stark durchscheinend (strong)',
};

function describeSpellcheck(result: UserPreferences): string {
  if (!result.spellcheck) return 'aus, der Browser markiert nichts';
  return result.spellcheckLanguage === null
    ? 'an, in der Sprache der Oberfläche'
    : `an, Sprache ${result.spellcheckLanguage}`;
}

const MARKER_SPAN_WORDS: Record<ActiveBlockMarkerSpan, string> = {
  block: 'den ganzen Block (block, Standard)',
  line: 'nur die Zeile mit dem Cursor (line)',
};

const CODE_LINE_NUMBER_WORDS: Record<CodeLineNumbers, string> = {
  off: 'aus (off)',
  hover: 'beim Überfahren mit der Maus (hover)',
  always: 'immer (always)',
};

const ACCENT_WORDS: Record<AccentColour, string> = {
  amber: 'Bernstein (amber), Standard und Markenfarbe',
  red: 'Rot (red)',
  violet: 'Violett (violet)',
  blue: 'Blau (blue)',
};

const MOTION_WORDS: Record<MotionLevel, string> = {
  off: 'aus (off): nichts gleitet oder blendet, wie bei reduzierter Bewegung des Systems',
  subtle: 'dezent (subtle): kurze Übergänge, Standard',
  more: 'mehr (more): längere Übergänge, Menüs wachsen aus ihrem Auslöser, KI-Text blendet ein',
};

export const OVERVIEW_BLOCK_WORDS: Record<OverviewBlock, string> = {
  recent: 'Weitermachen (recent)',
  upcoming: 'Demnächst fällig (upcoming)',
  chats: 'Letzte KI-Chats (chats)',
  attention: 'Liegen geblieben (attention)',
  databases: 'Datenbanken (databases)',
  sections: 'Bereiche (sections)',
};

export const OVERVIEW_WIDTH_WORDS: Record<OverviewLayout['width'], string> = {
  narrow: 'schmal (narrow, Standard)',
  wide: 'breit (wide)',
  full: 'volle Breite (full)',
};

function describeOverviewLayout(layout: OverviewLayout): string {
  const blocks = layout.blocks.map(
    (entry) =>
      `${OVERVIEW_BLOCK_WORDS[entry.block]} ${entry.size}${entry.hidden ? ' ausgeblendet' : ''}`,
  );
  return `Breite ${OVERVIEW_WIDTH_WORDS[layout.width]}; Reihenfolge ${blocks.join(', ')}`;
}

function renderPreferences(result: UserPreferences): string {
  return [
    `Sprache der Oberfläche: ${describeLocale(result.locale)}.`,
    `Uhrzeit: ${TIME_FORMAT_WORDS[result.timeFormat]}.`,
    `Zeitzone: ${result.timeZone === null ? 'wie das Gerät (null), also die Zeitzone des Browsers' : result.timeZone}.`,
    `Scrollen im KI-Chat: ${describeChatScroll(result.chatScroll)}.`,
    `Modelle im Auswahlmenü des KI-Chats: ${describeChatModels(result.chatModels)}.`,
    `Angepinnte Gliederung: ${describeOutlinePinned(result.outlinePinned)}.`,
    `Transparenz der überlagernden Gliederung: ${TRANSPARENCY_WORDS[result.outlineTransparency]}` +
      (result.outlinePinned === 'overlay' ? '.' : ', wirkt nur beim Überlagern.'),
    `Ausweichen für die Schreibzeile: ${result.outlineDodge ? 'an' : 'aus'}` +
      (result.outlinePinned === 'overlay' ? '.' : ', wirkt nur beim Überlagern.'),
    `Gliederung beim Überfahren aufklappen: ${result.outlineHoverExpand ? 'an' : 'aus'}.`,
    `Markierung des Blocks mit dem Cursor am linken Rand: ${result.activeBlockMarker ? 'an' : 'aus'}.`,
    `Die Markierung reicht über: ${MARKER_SPAN_WORDS[result.activeBlockMarkerSpan]}` +
      (result.activeBlockMarker ? '.' : ', wirkt nur, wenn die Markierung an ist.'),
    `Gerätetyp (Desktop oder Mobil) anderen auf derselben Seite zeigen: ${result.presenceDeviceType ? 'an' : 'aus'}.`,
    `Browser-Benachrichtigung, wenn eine längere KI-Antwort fertig ist und der Tab nicht im Blick ist: ${result.chatDoneNotification ? 'an' : 'aus'}.`,
    `Rechtschreibprüfung des Browsers: ${describeSpellcheck(result)}.`,
    `Kurzzeichen beim Tippen in Symbole verwandeln (symbolShortcuts, ${SYMBOL_SHORTCUT_LIST}): ${result.symbolShortcuts ? 'an' : 'aus'}.`,
    `Zeilennummern in Codeblöcken: ${CODE_LINE_NUMBER_WORDS[result.codeLineNumbers]}.`,
    `Animationen: ${MOTION_WORDS[result.motion]}; reduzierte Bewegung im Betriebssystem geht immer vor.`,
    `Akzentfarbe der Oberfläche: ${ACCENT_WORDS[result.accent]}; das Logo bleibt immer Bernstein.`,
    `Fokus-Modus (Navigation, Kopfleiste und Kontextbereich blenden beim Schreiben aus): ${result.typingFocus ? 'an' : 'aus'}.`,
    `„Demnächst fällig“ auf der Startseite eines Arbeitsbereichs: ${result.overviewUpcoming ? 'an' : 'aus'}.`,
    `Startseite eines Arbeitsbereichs (overviewLayout): ${describeOverviewLayout(result.overviewLayout)}.`,
    `Logo öffnet: ${
      result.homeWorkspaceId === null
        ? 'den zuletzt genutzten Arbeitsbereich (homeWorkspaceId null)'
        : `den Arbeitsbereich ${result.homeWorkspaceId} (homeWorkspaceId)`
    }.`,
  ].join('\n');
}

export const userPreferencesTool: AnyToolDefinition = defineTool({
  name: 'exo_me_preferences',
  description:
    'Zeigt die persönlichen Einstellungen dieses Kontos, die auf jedem Gerät gelten: die ' +
    'Sprache der Oberfläche, wie Uhrzeiten geschrieben werden, wie der KI-Chat scrollt, während eine Antwort entsteht, ' +
    'welche Modelle das Auswahlmenü des KI-Chats anbietet, und wie ' +
    'sich die angepinnte Gliederung einer Seite verhält, und ob der Editor den Block mit dem ' +
    'Cursor am linken Rand markiert und ob nur dessen Zeile (activeBlockMarkerSpan block oder ' +
    'line), ob andere auf derselben Seite neben deinem Avatar sehen, ' +
    'ob du am Desktop oder mobil bist (presenceDeviceType), ob ein offener Tab sich mit einer ' +
    'Browser-Benachrichtigung meldet, wenn eine längere KI-Antwort fertig ist ' +
    '(chatDoneNotification), ob Codeblöcke blasse Zeilennummern zeigen (codeLineNumbers off, ' +
    'hover oder always), wie viel sich die Oberfläche bewegt (motion off, subtle oder more), ' +
    'in welcher Akzentfarbe sie zeichnet (accent amber, red, violet oder blue), ' +
    'ob beim Schreiben der Fokus-Modus die Bedienelemente ausblendet (typingFocus), ' +
    'ob die Startseite eines Arbeitsbereichs „Demnächst fällig“ zeigt (overviewUpcoming), ' +
    'wie die Startseite eines Arbeitsbereichs angeordnet ist (overviewLayout: Breite, ' +
    'Reihenfolge, Größe und Sichtbarkeit ihrer Bereiche, gleich für alle Arbeitsbereiche), ' +
    'welchen Arbeitsbereich das Logo öffnet (homeWorkspaceId, null heißt den zuletzt genutzten), ' +
    'und die Rechtschreibprüfung des Browsers (spellcheck true ' +
    'oder false, spellcheckLanguage ein Sprachkürzel oder null für die Sprache der ' +
    'Oberfläche), und ob der Editor Kurzzeichen wie (/) beim Tippen in Symbole verwandelt ' +
    '(symbolShortcuts true oder false). locale null heißt, dass nie eine ' +
    'gewählt wurde; dann richtet sich die Oberfläche nach dem Browser. timeFormat ist auto ' +
    '(wie die Sprache es schreibt, Standard), 24h oder 12h. timeZone ist eine IANA-Zeitzone ' +
    'wie Europe/Berlin, in der Zeiten in der Oberfläche, in Mails und Push genannt werden, oder ' +
    'null (Standard: wie das Gerät, also die Zeitzone des Browsers). chatScroll ist follow ' +
    '(mitlaufen, Standard) oder answerStart (am Antwortanfang bleiben). outlinePinned ist ' +
    'column (eigene Spalte, der Text weicht aus, Standard) oder overlay (über dem Text), ' +
    'outlineTransparency none, light oder strong, outlineDodge, outlineHoverExpand und ' +
    'activeBlockMarker, presenceDeviceType und chatDoneNotification true oder false. chatModels ist die Liste der Modell-Slugs, die das ' +
    'Modellmenü im KI-Chat zeigt; leer heißt keine Auswahl, dann zeigt es alle. Darunter ' +
    'stehen alle freigeschalteten Modelle mit ihrem Slug, damit sich chatModels setzen lässt.',
  inputSchema: z.object({}),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: false,
  async execute(client) {
    const result = await client.request({
      method: 'GET',
      path: '/api/me/preferences',
      responseSchema: userPreferencesSchema,
    });
    // The slugs `chatModels` may name: without them an agent asked to "only
    // show Claude in the chat" would have to guess (issue #271).
    const registry = await client.request({
      method: 'GET',
      path: '/api/ai/models',
      responseSchema: aiModelListResponseSchema,
    });
    return {
      text: `${renderPreferences(result)}\n${renderOfferedModels(registry, result.chatModels)}`,
      data: { ...result, offeredModels: registry.models.map((model) => model.slug) },
    };
  },
});

export const userPreferencesSetTool: AnyToolDefinition = defineTool({
  name: 'exo_me_preferences_set',
  description:
    'Ändert persönliche Einstellungen dieses Kontos, auf allen Geräten. Nur was genannt ist, ' +
    'ändert sich. locale: de, en, es, fr, it, nl, pl, pt-BR, oder null, um die eigene Wahl zu ' +
    'löschen und wieder dem Browser zu folgen; übersetzt wird nur die Oberfläche, nie die ' +
    'Inhalte der Seiten. timeFormat: auto (Uhrzeiten so, wie die Sprache der Oberfläche sie ' +
    'schreibt, Standard), 24h (immer 14:30) oder 12h (immer 2:30 PM); gespeicherte Zeitpunkte ' +
    'bleiben UTC, ein Datum ohne Uhrzeit hat keine. timeZone: eine IANA-Zeitzone wie ' +
    'Europe/Berlin oder America/New_York, in der die Oberfläche auf jedem Gerät Uhrzeiten ' +
    'zeigt und Mails und Push an dieses Konto Zeiten nennen; eine unbekannte wird abgelehnt. ' +
    'null (Standard) folgt dem Gerät, also der Zeitzone des Browsers. Gespeicherte Zeitpunkte ' +
    'bleiben UTC. chatScroll: follow (der KI-Chat läuft mit der wachsenden Antwort mit, ' +
    'Standard) oder answerStart (die Frage rückt beim Start einer Antwort einmal nach oben, ' +
    'danach bleibt die Ansicht stehen und die Antwort wächst nach unten weiter). ' +
    'outlinePinned: column (die angepinnte Gliederung bekommt eine eigene Spalte, der Text ' +
    'weicht aus, Standard) oder overlay (sie liegt über dem Text und verdeckt ihn, wo der Rand ' +
    'nicht reicht). outlineTransparency: none (deckend, Standard), light oder strong (der ' +
    'verdeckte Text scheint durch; unter der Maus oder mit Tastaturfokus wird die Gliederung ' +
    'wieder voll sichtbar); wirkt nur bei overlay. outlineDodge: true (Standard) lässt die ' +
    'überlagernde Gliederung nach oben oder unten ausweichen, sobald der Cursor in einer Zeile ' +
    'steht, die sie verdecken würde; false lässt sie stehen; wirkt nur bei overlay. ' +
    'outlineHoverExpand: true öffnet die Liste der Gliederung, sobald die Maus auf der Skala ' +
    'am rechten Rand ruht, false (Standard) erst beim Klick. activeBlockMarker: true ' +
    '(Standard) zeigt beim Schreiben einen feinen Strich im linken Rand neben dem Block, in ' +
    'dem der Cursor steht; false lässt ihn weg. activeBlockMarkerSpan: block (Standard) lässt ' +
    'den Strich so hoch sein wie der ganze Block, line nur so hoch wie die Zeile, in der der ' +
    'Cursor steht, auch in einem umbrechenden Absatz; er folgt dem Cursor beim Tippen und beim ' +
    'Umbruch. Im Codeblock markiert er in beiden Fällen nur die Codezeile. presenceDeviceType: true (Standard) lässt ' +
    'die anderen, die dieselbe Seite gerade offen haben, neben deinem Avatar „Desktop“ oder ' +
    '„Mobil“ sehen (grob, im Browser aus Zeiger und Bildschirmbreite bestimmt, nie aus dem ' +
    'User-Agent, nirgends gespeichert); false sendet keinen Gerätetyp. chatDoneNotification: ' +
    'true (Standard) lässt einen offenen eXocortex-Tab eine Benachrichtigung von Browser bzw. ' +
    'Betriebssystem zeigen, sobald eine KI-Antwort fertig ist, fehlschlägt oder mit einer ' +
    'Rückfrage endet, die mindestens 20 Sekunden gebraucht hat, und nur, wenn der Tab gerade ' +
    'nicht sichtbar ist; sie nennt nur den Chat, nie die Antwort. Wirkt erst, wenn der Browser ' +
    'die Erlaubnis hat (die fragt nur die Person selbst in den Einstellungen ab, ein Agent kann ' +
    'sie nicht erteilen); false schaltet es ab. Für geschlossene Tabs und andere Geräte ist ' +
    'das die Push-Art AI_RUN, pro Gerät über exo_push_device_update. codeLineNumbers: off ' +
    '(keine Zeilennummern), hover (Standard: blasse Nummern am linken Rand eines Codeblocks, ' +
    'solange die Maus auf ihm ruht) oder always (immer); nur die Anzeige im Editor, die Nummern ' +
    'sind nie Teil des Codes und werden nicht mitkopiert oder exportiert. motion: off ' +
    '(keine Übergänge und Animationen, Menüs und Ladezustände erscheinen einfach), subtle ' +
    '(Standard: die kurzen Übergänge der Oberfläche) oder more (längere Übergänge, Menüs ' +
    'wachsen aus ihrem Auslöser, der Text der KI blendet beim Entstehen ein); jede Bewegung ' +
    'zeigt einen Zustand, keine ist Dekoration. Hat das Betriebssystem reduzierte Bewegung ' +
    'eingestellt, gilt immer off. accent: die Akzentfarbe, in der die Oberfläche Knöpfe, ' +
    'Auswahl, Fokusring und Hervorhebungen zeichnet: amber (Standard, die Markenfarbe ' +
    'Bernstein), red, violet oder blue; jede ist auf WCAG AA geprüft, das Logo bleibt ' +
    'Bernstein. typingFocus: true blendet Navigation, Kopfleiste und ' +
    'Kontextbereich aus, sobald im Editor einer Seite getippt wird, und bei der ersten ' +
    'Mausbewegung wieder ein; nichts verschiebt sich dabei. false (Standard) lässt alles ' +
    'stehen. overviewUpcoming: true (Standard) zeigt auf der Startseite jedes ' +
    'Arbeitsbereichs „Demnächst fällig“, die Zeilen aus Kalender-Ansichten mit einem Datum in ' +
    'den nächsten sieben Tagen (lesbar über exo_workspace_overview); false blendet den ' +
    'Bereich aus und spart die Abfrage. overviewLayout: wie diese Person die Startseite ' +
    'eines Arbeitsbereichs anordnet, eine Anordnung für alle Arbeitsbereiche. Bereiche ' +
    '(block): recent (Weitermachen), upcoming (Demnächst fällig), chats (Letzte KI-Chats), ' +
    'attention (Liegen geblieben), databases (Datenbanken), sections (Bereiche). width: narrow ' +
    '(Standard), wide oder full, wie bei Seiten. blocks: Liste von {block, size, hidden}; ' +
    'size small (ein Drittel der Zeile), medium (die Hälfte), large (zwei Drittel) oder full ' +
    '(die ganze Zeile), ein Bereich allein in seiner Zeile wird breiter, auf dem Handy ist ' +
    'alles einspaltig; hidden true blendet aus. Nur die genannten Bereiche und Felder ' +
    'ändern sich, blocks verschiebt nichts. order: Liste von Bereichen, die genannten ' +
    'kommen in dieser Reihenfolge nach vorn, der Rest folgt in seiner bisherigen. hidden von ' +
    'upcoming ist dasselbe wie overviewUpcoming false. overviewLayout null setzt alles auf ' +
    'den Standard zurück, „Demnächst fällig“ eingeschlossen. homeWorkspaceId: die Id eines Arbeitsbereichs, in dem ' +
    'dieses Konto Mitglied ist (exo_list_workspaces nennt sie); das Logo oben links und der ' +
    'Einstieg /arbeitsbereich öffnen dann auf jedem Gerät dessen Startseite. null (Standard) ' +
    'öffnet den Arbeitsbereich, in dem dieser Browser zuletzt war. Ein fremder oder unbekannter ' +
    'Arbeitsbereich wird abgelehnt; verlässt das Konto den gewählten später oder wird er ' +
    'archiviert, liest sich die Einstellung als null und das Logo fällt auf den zuletzt ' +
    'genutzten zurück. chatModels: die Liste der Modell-Slugs, die ' +
    'das Modellmenü im KI-Chat anbieten soll (ersetzt die ganze Liste; die Slugs nennt ' +
    'exo_me_preferences, ein Slug, den es nicht gibt, wird abgelehnt); das Modell des offenen ' +
    'Chats und das Standardmodell bleiben immer sichtbar, und im Menü führt „Alle Modelle ' +
    'anzeigen“ zum Rest. [] löscht die Auswahl, dann zeigt das Menü wieder alle Modelle. ' +
    'spellcheck: true (Standard) lässt den Browser im Editor, im Seitentitel und im ' +
    'Eingabefeld des KI-Chats Rechtschreibfehler unterstreichen, false schaltet das ab. ' +
    `spellcheckLanguage: ${SPELLCHECK_LANGUAGES.join(', ')} oder null (Standard: die Sprache ` +
    'der Oberfläche); sagt dem Browser, in welcher Sprache geschrieben wird. Geprüft wird nur ' +
    'im Browser mit dessen Wörterbüchern, eXocortex schickt keinen Text irgendwohin. Firefox ' +
    'richtet sich nach dieser Sprache, Chrome und Edge prüfen mit den Sprachen aus ihren ' +
    'eigenen Einstellungen. symbolShortcuts: true (Standard) lässt den Editor diese ' +
    `Kurzzeichen beim Tippen der schließenden Klammer in Symbole verwandeln: ${SYMBOL_SHORTCUT_LIST}; ` +
    'nur kleingeschrieben, nie im Code, Strg + Z direkt danach holt die Klammern zurück. ' +
    'false lässt sie stehen. Betrifft nur das Tippen im Browser; was ein Agent schreibt, ' +
    'wird nie umgewandelt.',
  inputSchema: updateUserPreferencesRequestSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: true,
  target: () => 'user-preferences',
  async execute(client, input) {
    const result = await client.request({
      method: 'PATCH',
      path: '/api/me/preferences',
      body: input,
      responseSchema: userPreferencesSchema,
    });
    return { text: renderPreferences(result), data: result };
  },
});

/** The look as a few lines a person can read back and an agent can change from. */
export function renderKnowledgeMapAppearance(result: KnowledgeMapAppearanceResponse): string {
  const { appearance: a } = result;
  const n = (value: number) => String(Math.round(value * 100) / 100);
  return [
    result.isDefault
      ? 'Aussehen der Wissenskarte: Standard (nie angepasst).'
      : 'Aussehen der Wissenskarte: persönlich angepasst.',
    `Bloom: Stärke ${n(a.bloom.strength)}, Radius ${n(a.bloom.radius)}, Schwelle ${n(a.bloom.threshold)}.`,
    `Sterne: Kern ${n(a.star.core)}, Halo ${n(a.star.halo)}, Weichheit ${n(a.star.softness)}. ` +
      `Sättigung ×${n(a.saturation)}, Farbraum-Korrektur ${a.colourCorrection ? 'an' : 'aus'}.`,
    'Punktfarben (Glow/Helligkeit): ' +
      KNOWLEDGE_MAP_POINT_COLOURS.map(
        (key) => `${key} ${n(a.points[key].glow)}/${n(a.points[key].lightness)}`,
      ).join(', ') +
      '.',
    'Pulsfarben (Glow): ' +
      KNOWLEDGE_MAP_PULSE_COLOURS.map((key) => `${key} ${n(a.pulses[key].glow)}`).join(', ') +
      '.',
  ].join('\n');
}

export const knowledgeMapAppearanceTool: AnyToolDefinition = defineTool({
  name: 'exo_knowledge_map_appearance',
  description:
    'Zeigt, wie die Wissenskarte für dieses Konto aussieht: Bloom (Stärke, Radius, Schwelle), ' +
    'die Sterne (Kern, Halo, Weichheit), Sättigung, Farbraum-Korrektur und pro Farbe Glow und ' +
    'Helligkeit. Gilt persönlich, auf allen Geräten und in jedem Arbeitsbereich.',
  inputSchema: z.object({}),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: false,
  async execute(client) {
    const result = await client.request({
      method: 'GET',
      path: '/api/me/knowledge-map-appearance',
      responseSchema: knowledgeMapAppearanceResponseSchema,
    });
    return { text: renderKnowledgeMapAppearance(result), data: result };
  },
});

export const knowledgeMapAppearanceSetTool: AnyToolDefinition = defineTool({
  name: 'exo_knowledge_map_appearance_set',
  description:
    'Ändert das Aussehen der Wissenskarte für dieses Konto. Nur was genannt ist, ändert sich, z. B. ' +
    '{"points":{"green":{"glow":0.8}}} macht die grünen Punkte leiser. Punktfarben: blue, green, ' +
    'purple, orange, pink, yellow, red, brown, gray, entity (glow 0 bis 3, lightness 0.25 bis ' +
    '0.85); Pulsfarben read, write, created, removed (glow 0 bis 3); bloom.strength 0 bis 2.5, ' +
    'bloom.radius 0 bis 1.5, bloom.threshold 0 bis 1; star.core 0.2 bis 1, star.halo 1 bis 6, ' +
    'star.softness 0.8 bis 5; saturation 0.5 bis 3; colourCorrection true/false. reset: true ' +
    'stellt alles auf den Standard zurück.',
  inputSchema: knowledgeMapAppearancePatchSchema.extend({ reset: z.boolean().optional() }),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: true,
  target: () => 'user-preferences:knowledge-map-appearance',
  async execute(client, input) {
    const { reset, ...patch } = input;
    // Two literal calls rather than one built request, so the catalogue gate
    // can read which routes this tool reaches.
    const result =
      reset === true
        ? await client.request({
            method: 'DELETE',
            path: '/api/me/knowledge-map-appearance',
            responseSchema: knowledgeMapAppearanceResponseSchema,
          })
        : await client.request({
            method: 'PATCH',
            path: '/api/me/knowledge-map-appearance',
            body: patch,
            responseSchema: knowledgeMapAppearanceResponseSchema,
          });
    return { text: renderKnowledgeMapAppearance(result), data: result };
  },
});

export const PREFERENCE_TOOLS: readonly AnyToolDefinition[] = [
  userPreferencesTool,
  userPreferencesSetTool,
  knowledgeMapAppearanceTool,
  knowledgeMapAppearanceSetTool,
];
