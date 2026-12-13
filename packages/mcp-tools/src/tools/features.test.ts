import { describe, expect, it } from 'vitest';

import { type ExocortexApiClient } from '../client.js';

import { featuresTool, queryWords, rankFeatures } from './features.js';

function feature(
  id: string,
  title: string,
  summary: string,
  details: string[],
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    area: 'datenbanken',
    title,
    summary,
    details,
    access: { ui: null, shortcuts: [], settings: [], tools: [] },
    since: '2026-10-01',
    references: [],
    isNew: false,
    ...overrides,
  };
}

const REGISTRY = {
  features: [
    feature('datenbanken', 'Datenbanken mit Zeilen, die richtige Seiten sind', 'Tabellen.', [
      'Ein Agent nennt Spalten und Auswahlwerte beim Namen, etwa Status: Erledigt.',
    ]),
    feature('datenbank-ansichten', 'Gespeicherte Ansichten', 'Tabelle, Board, Galerie.', [
      'Filter auf eine Auswahl.',
    ]),
    feature(
      'auswahlfarben',
      'Farben für Auswahlwerte',
      'Jede Auswahl hat eine Farbe.',
      ['Absatz.'],
      { access: { ui: null, shortcuts: [], settings: [], tools: ['exo_database_option_update'] } },
    ),
    ...Array.from({ length: 14 }, (_, index) =>
      feature(
        `seite-${String(index)}`,
        `Seitenfunktion ${String(index)}`,
        'Etwas mit Seiten.',
        ['Lang '.repeat(200)],
        { area: 'seiten' },
      ),
    ),
  ],
  areas: [
    { id: 'datenbanken', label: 'Datenbanken', description: 'Tabellen aus Seiten.' },
    { id: 'seiten', label: 'Seiten und Editor', description: 'Schreiben.' },
  ],
  seenUpTo: null,
  newCount: 0,
};

const client: ExocortexApiClient = {
  async request(input) {
    return input.responseSchema.parse(REGISTRY);
  },
  async upload() {
    throw new Error('not used');
  },
};

describe('exo_features (issue #393)', () => {
  it('reads the words of a query, without short words, stop words or accents', () => {
    expect(queryWords('Geht die Auswahl jetzt mit Namen statt Kennung?')).toEqual([
      'auswahl',
      'namen',
      'kennung',
    ]);
    expect(queryWords('Größe')).toEqual(['grosse']);
  });

  it('ranks entries holding more of the words first, a title above a paragraph', () => {
    const ranked = rankFeatures(REGISTRY.features, 'Auswahl Namen');
    expect(ranked.map((entry) => entry.id).slice(0, 3)).toEqual([
      'datenbanken',
      'auswahlfarben',
      'datenbank-ansichten',
    ]);
    expect(rankFeatures(REGISTRY.features, 'option_update').map((entry) => entry.id)).toEqual([
      'auswahlfarben',
    ]);
  });

  it('finds a multi-word question the whole phrase would have missed', async () => {
    const result = await featuresTool.run(client, { query: 'Auswahlwerte beim Namen schreiben' });
    expect(result.text.startsWith('### Datenbanken mit Zeilen')).toBe(true);
    expect(result.text).toContain('steht maßgeblich in seiner eigenen Beschreibung');
  });

  it('answers a long list with titles only, and never more than three entries in full', async () => {
    const all = await featuresTool.run(client, {});
    expect(all.text).toContain('17 Funktionen in diesen Bereichen');
    expect(all.text).toContain('- seiten (14): Seiten und Editor');
    expect(all.text).not.toContain('Seitenfunktion');

    const area = await featuresTool.run(client, { area: 'seiten', detailed: true });
    expect(area.text).toContain('- Seitenfunktion 3 (seit 2026-10-01)');
    expect(area.text).not.toContain('Lang Lang');
    expect(area.text).toContain('14 Einträge, ab 13 nur mit Titel');

    const detailed = await featuresTool.run(client, { query: 'Seitenfunktion', detailed: true });
    expect(detailed.text.split('\n').filter((line) => line.startsWith('Lang ')).length).toBe(3);
    expect(detailed.text).toContain(
      'Weitere Treffer, schwächer:\n- Seitenfunktion 3 (seit 2026-10-01)',
    );
  });

  it('points at the tools themselves when nothing matches', async () => {
    const result = await featuresTool.run(client, { query: 'Quantencomputer' });
    expect(result.text).toContain('Keine Funktion passt zu „Quantencomputer“');
    expect(result.text).toContain('steht maßgeblich in seiner eigenen Beschreibung');
  });
});
