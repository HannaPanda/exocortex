import { z } from 'zod';

import { type FeatureArea, featureListResponseSchema } from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

type FeatureEntry = z.infer<typeof featureListResponseSchema>['features'][number];

/**
 * Up to this many matches each carries its summary; above it the answer is a
 * table of contents of titles (issue #393). A run that asked for a whole area
 * with `detailed` got 27,000 to 30,000 characters back, several times in a
 * row, and every one of them travelled again with each later turn.
 */
const SUMMARY_LIMIT = 12;

/**
 * A ranked answer is about the best few: up to this many matches all carry
 * their summary, above it only the best {@link DETAIL_LIMIT} do and the rest
 * are named by title, at most {@link TITLE_LIMIT} of them.
 */
const RANKED_SUMMARY_LIMIT = 6;
const TITLE_LIMIT = 15;

/**
 * Three is where a list stops being an answer and starts being a table of
 * contents. Below it the caller asked about something specific and wants the
 * whole entry; `detailed` never opens more than this many, best match first.
 */
const DETAIL_LIMIT = 3;

/** Words that carry no meaning of their own in a question about a feature. */
const STOP_WORDS = new Set([
  'aber',
  'als',
  'auch',
  'auf',
  'aus',
  'bei',
  'das',
  'dem',
  'den',
  'der',
  'des',
  'die',
  'ein',
  'eine',
  'einer',
  'eines',
  'für',
  'fuer',
  'geht',
  'gibt',
  'hat',
  'ich',
  'hier',
  'ist',
  'jetzt',
  'kann',
  'man',
  'mit',
  'nach',
  'nicht',
  'oder',
  'ohne',
  'per',
  'sich',
  'statt',
  'und',
  'was',
  'von',
  'vom',
  'wie',
  'wird',
  'zum',
  'zur',
  'the',
  'and',
  'for',
  'with',
]);

/** Lower case, without accents, `ß` as `ss`: "Beschriftungen" and "beschriftung" meet. */
function fold(text: string): string {
  return text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss');
}

/** The words of a query worth looking for, each at least three letters. */
export function queryWords(query: string): string[] {
  const words = fold(query)
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word));
  return [...new Set(words)];
}

/**
 * How well one entry answers the query's words: how many of them it holds,
 * then where (a word in the title or a tool name weighs more than one deep in
 * a paragraph). Substrings, so "Auswahl" finds "Auswahlwerte". Zero is no
 * match at all.
 */
export function featureScore(
  feature: Pick<FeatureEntry, 'id' | 'title' | 'summary' | 'details' | 'access'>,
  words: readonly string[],
): { matched: number; weight: number } {
  const fields: [string, number][] = [
    [fold(`${feature.title} ${feature.id} ${feature.access.tools.join(' ')}`), 3],
    [fold(feature.summary), 2],
    [fold(feature.details.join(' ')), 1],
  ];
  let matched = 0;
  let weight = 0;
  for (const word of words) {
    const best = Math.max(0, ...fields.map(([text, w]) => (text.includes(word) ? w : 0)));
    if (best > 0) {
      matched += 1;
      weight += best;
    }
  }
  return { matched, weight };
}

/**
 * The matches for a query, best first: every word present before most, most
 * before few, heavier places before lighter ones, and the registry's own order
 * where nothing else decides.
 */
export function rankFeatures<T extends Parameters<typeof featureScore>[0]>(
  features: readonly T[],
  query: string,
): T[] {
  const words = queryWords(query);
  // A query of nothing but short or empty words matches the way it always did.
  if (words.length === 0) {
    const needle = fold(query.trim());
    return features.filter((feature) =>
      fold(`${feature.title} ${feature.summary} ${feature.details.join(' ')}`).includes(needle),
    );
  }
  return features
    .map((feature, index) => ({ feature, index, score: featureScore(feature, words) }))
    .filter((entry) => entry.score.matched > 0)
    .sort(
      (a, b) =>
        b.score.matched - a.score.matched || b.score.weight - a.score.weight || a.index - b.index,
    )
    .map((entry) => entry.feature);
}

/**
 * Said under every answer to a question (issue #393). The runs that named
 * this asked whether a database tool now takes names instead of ids, and
 * searched this list fourteen times in new words while the answer stood in the
 * tool's own description all along.
 */
const AUTHORITY_NOTE =
  'Diese Liste beschreibt die Installation für Menschen. Was ein Werkzeug annimmt und kann ' +
  '(Parameter, erlaubte Werte, Namen statt Kennungen), steht maßgeblich in seiner eigenen ' +
  'Beschreibung und seinem Eingabeschema; lies dort nach, statt hier mit weiteren Worten zu suchen.';

function accessLines(feature: FeatureEntry): string[] {
  const access: string[] = [];
  if (feature.access.ui !== null) {
    const path = feature.access.ui.path;
    access.push(`Bildschirm: ${feature.access.ui.where}${path === null ? '' : ` (${path})`}`);
  }
  if (feature.access.shortcuts.length > 0) {
    access.push(`Tastenkürzel: ${feature.access.shortcuts.join(', ')}`);
  }
  if (feature.access.tools.length > 0) access.push(`Werkzeuge: ${feature.access.tools.join(', ')}`);
  if (feature.access.settings.length > 0) {
    access.push(`Einstellungen: ${feature.access.settings.join(', ')}`);
  }
  return access.map((line) => `- ${line}`);
}

/**
 * The feature registry as a tool (issue #80, ADR-040).
 *
 * Here for the same reason the help page is: an agent that has been asked
 * "can eXocortex do X" otherwise answers from whatever it remembers of the
 * repository, which is a year out of date the moment the session starts. This
 * returns what is actually built, with the door named.
 */
export const featuresTool: AnyToolDefinition = defineTool({
  name: 'exo_features',
  description:
    'Listet die Funktionen dieser eXocortex-Installation in verständlicher Form, mit Bereich, ' +
    'Zugang (Bildschirm, Tastenkürzel, Werkzeuge, Einstellungen) und dem Datum, seit wann es sie gibt. ' +
    'Nimm das, statt aus dem Gedächtnis zu beantworten, was die Installation kann. ' +
    'Eine Suche nach mehreren Wörtern liefert die besten Treffer zuerst; bei wenigen Treffern ' +
    'kommt die ausführliche Beschreibung mit, bei vielen nur die Titel. Ein Aufruf mit ' +
    'treffenden Wörtern reicht meist. Was ein Werkzeug annimmt und kann, steht maßgeblich in ' +
    'seiner eigenen Beschreibung, nicht hier.',
  inputSchema: z.object({
    area: z.string().optional().describe('Nur diesen Bereich, z. B. "datenbanken".'),
    query: z
      .string()
      .optional()
      .describe(
        'Wörter, nach denen gesucht wird, z. B. "Datenbank Auswahl Namen". Treffer mit den ' +
          'meisten Wörtern zuerst.',
      ),
    since: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe('Nur was an diesem Tag oder später dazukam, als YYYY-MM-DD.'),
    detailed: z
      .boolean()
      .optional()
      .describe(
        `Die ausführliche Beschreibung der besten ${String(DETAIL_LIMIT)} Treffer mitliefern ` +
          `(true) oder weglassen (false). Ohne Angabe passiert das bei bis zu ${String(DETAIL_LIMIT)} ` +
          'Treffern von selbst.',
      ),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'core',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: '/api/features',
      responseSchema: featureListResponseSchema,
    });

    const filtered = result.features.filter(
      (feature) =>
        (input.area === undefined || feature.area === input.area) &&
        (input.since === undefined || feature.since >= input.since),
    );
    const query = input.query?.trim() ?? '';
    const asked = query.length > 0;
    const matching = asked ? rankFeatures(filtered, query) : filtered;

    if (matching.length === 0) {
      return {
        text: asked
          ? `Keine Funktion passt zu „${query}“. ${AUTHORITY_NOTE}`
          : 'Keine Funktion passt zu dieser Einschränkung.',
        data: { features: [] },
      };
    }

    const areaInfo = new Map(result.areas.map((info) => [info.id, info]));
    const detailCount =
      input.detailed === false
        ? 0
        : input.detailed === true || matching.length <= DETAIL_LIMIT
          ? DETAIL_LIMIT
          : 0;
    const entry = (feature: FeatureEntry, index: number, suffix: string): string[] => [
      `### ${feature.title} (seit ${feature.since}${suffix})`,
      feature.summary,
      ...(index < detailCount ? feature.details.flatMap((paragraph) => ['', paragraph]) : []),
      ...accessLines(feature),
      '',
    ];
    const lines: string[] = [];

    if (asked) {
      // Ranked: best first, the area named per entry rather than as a heading.
      const full = matching.length <= RANKED_SUMMARY_LIMIT ? matching.length : DETAIL_LIMIT;
      matching.slice(0, full).forEach((feature, index) => {
        lines.push(
          ...entry(feature, index, `, ${areaInfo.get(feature.area)?.label ?? feature.area}`),
        );
      });
      const titled = matching.slice(full, full + TITLE_LIMIT);
      if (titled.length > 0) {
        lines.push('Weitere Treffer, schwächer:');
        for (const feature of titled) lines.push(`- ${feature.title} (seit ${feature.since})`);
      }
      const rest = matching.length - full - titled.length;
      if (rest > 0) lines.push(`… und ${String(rest)} weitere.`);
      lines.push('', AUTHORITY_NOTE);
    } else if (input.area === undefined && input.since === undefined) {
      // No question at all: the areas, so the next call can be a narrow one.
      lines.push(`${String(matching.length)} Funktionen in diesen Bereichen:`, '');
      for (const info of result.areas) {
        const count = matching.filter((feature) => feature.area === info.id).length;
        if (count > 0)
          lines.push(`- ${info.id} (${String(count)}): ${info.label}. ${info.description}`);
      }
      lines.push(
        '',
        'Frag mit area für die Titel eines Bereichs, mit query für die passenden Einträge, ' +
          'mit since für das Neue.',
      );
    } else {
      // The headings come with the list, in the caller's language, like the rest.
      const titlesOnly = matching.length > SUMMARY_LIMIT;
      let area: FeatureArea | null = null;
      matching.forEach((feature, index) => {
        if (feature.area !== area) {
          area = feature.area;
          const info = areaInfo.get(feature.area);
          lines.push('', `## ${info?.label ?? feature.area}`, '');
          if (info !== undefined && !titlesOnly) lines.push(info.description, '');
        }
        if (titlesOnly) lines.push(`- ${feature.title} (seit ${feature.since})`);
        else lines.push(...entry(feature, index, ''));
      });
      if (titlesOnly) {
        lines.push(
          '',
          `${String(matching.length)} Einträge, ab ${String(SUMMARY_LIMIT + 1)} nur mit Titel. ` +
            'Für Beschreibung und Zugang frag mit query nach treffenden Wörtern.',
        );
      }
    }

    return { text: lines.join('\n').trim(), data: { features: matching } };
  },
});

export const FEATURE_TOOLS: readonly AnyToolDefinition[] = [featuresTool];
