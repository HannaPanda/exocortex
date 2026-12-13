import { describe, expect, it } from 'vitest';

import {
  describeToolLoop,
  FEATURE_LOOKUP_HINT_AT,
  featureLookupHint,
  repeatHint,
  SEARCH_STREAK_HINT_AT,
  searchStreakHint,
  ToolCallLedger,
  WRITE_REPEAT_HINT_AT,
  writeRepeatHint,
} from './tool-ledger';

function book(
  ledger: ToolCallLedger,
  name: string,
  argumentsJson: string,
  resultText: string,
  comparable = true,
): ReturnType<ToolCallLedger['record']> {
  return ledger.record({ name, argumentsJson, resultText, comparable });
}

describe('ToolCallLedger', () => {
  it('names the earlier call when the answer is the same one again', () => {
    const ledger = new ToolCallLedger();
    book(ledger, 'exo_search', '{"q":"Tumorambulanz"}', 'Ein Treffer');
    book(ledger, 'exo_page_read', '{"documentId":"a"}', 'Eine Seite');
    const third = book(ledger, 'exo_search', '{"q":"Tumorambulanz"}', 'Ein Treffer');

    expect(third).toEqual({ call: 3, repeatOf: 1, sameWrites: 0, searches: 0, featureLookups: 0 });
  });

  it('lets the same question through once its answer has changed', () => {
    const ledger = new ToolCallLedger();
    book(ledger, 'exo_project_build_status', '{"buildId":"b"}', 'läuft');
    const second = book(ledger, 'exo_project_build_status', '{"buildId":"b"}', 'fertig');
    const third = book(ledger, 'exo_project_build_status', '{"buildId":"b"}', 'fertig');

    // A run waiting for something is never refused while the something moves:
    // only the answer that stopped moving is refused.
    expect(second.repeatOf).toBeNull();
    expect(third.repeatOf).toBe(2);
  });

  it('reads two orderings of the same arguments as one question', () => {
    const ledger = new ToolCallLedger();
    book(ledger, 'exo_search', '{"q":"x","workspaceId":"w"}', 'Treffer');
    const second = book(ledger, 'exo_search', '{"workspaceId":"w","q":"x"}', 'Treffer');

    expect(second.repeatOf).toBe(1);
  });

  it('never calls a write a repeat, so the confirmation gate keeps working', () => {
    const ledger = new ToolCallLedger();
    book(ledger, 'exo_page_delete', '{"documentId":"a"}', 'Bestätigung nötig', false);
    const second = book(
      ledger,
      'exo_page_delete',
      '{"documentId":"a"}',
      'Bestätigung nötig',
      false,
    );

    expect(second.repeatOf).toBeNull();
  });

  it('counts the same write with the same answer, from the second time on as a repeat (#217)', () => {
    const ledger = new ToolCallLedger();
    const rename = (): ReturnType<ToolCallLedger['record']> =>
      ledger.record({
        name: 'exo_page_rename',
        argumentsJson: '{"documentId":"a","title":"Kartons"}',
        resultText: 'Seite umbenannt: Kartons (id: a, type: PAGE)',
        comparable: false,
        write: true,
      });

    expect(rename().sameWrites).toBe(1);
    const second = rename();
    expect(second.sameWrites).toBe(WRITE_REPEAT_HINT_AT);
    // Reported, never swapped for a hint: the write did happen.
    expect(second.repeatOf).toBeNull();
    expect(rename().sameWrites).toBe(3);
    expect(ledger.tallies()).toEqual([{ name: 'exo_page_rename', calls: 3, repeats: 2, chars: 0 }]);
  });

  it('starts counting again when the same write answers something else', () => {
    const ledger = new ToolCallLedger();
    const write = (resultText: string): number =>
      ledger.record({
        name: 'exo_page_patch',
        argumentsJson: '{"documentId":"a"}',
        resultText,
        comparable: false,
        write: true,
      }).sameWrites;

    write('Revision 1');
    write('Revision 1');
    expect(write('Revision 2')).toBe(1);
  });

  it('counts calls and characters per tool, the biggest spender first', () => {
    const ledger = new ToolCallLedger();
    book(ledger, 'exo_search', '{"q":"a"}', 'x'.repeat(100));
    book(ledger, 'exo_search', '{"q":"b"}', 'y'.repeat(200));
    book(ledger, 'exo_search', '{"q":"a"}', 'x'.repeat(100));
    book(ledger, 'exo_page_read', '{"documentId":"a"}', 'z'.repeat(50));

    expect(ledger.tallies()).toEqual([
      { name: 'exo_search', calls: 3, repeats: 1, chars: 300 },
      { name: 'exo_page_read', calls: 1, repeats: 0, chars: 50 },
    ]);
  });
});

describe('search streak (#216)', () => {
  it('numbers every search that answered something new, across the search tools', () => {
    const ledger = new ToolCallLedger();
    const counts = [
      book(ledger, 'exo_search', '{"q":"Rechnungsablauf"}', 'Treffer A'),
      book(ledger, 'exo_workflow_list', '{}', 'Dieser Arbeitsbereich hat noch keine Workflows.'),
      book(ledger, 'exo_chat_search', '{"q":"Rechnung"}', 'Treffer B'),
      book(ledger, 'exo_search', '{"q":"Rechnungsablauf"}', 'Treffer A'),
      book(ledger, 'exo_context_compile', '{"q":"Rechnungen"}', 'Treffer C'),
      book(ledger, 'exo_search', '{"q":"Invoice"}', 'Treffer D'),
    ].map((verdict) => verdict.searches);

    // The list is no search, and the repeat is answered by its own hint.
    expect(counts).toEqual([1, 0, 2, 0, 3, SEARCH_STREAK_HINT_AT]);
  });

  it('does not count a failed search', () => {
    const ledger = new ToolCallLedger();
    const failed = book(ledger, 'exo_search', '{"q":"x"}', 'Fehler', false);
    const next = book(ledger, 'exo_search', '{"q":"y"}', 'Treffer');

    expect([failed.searches, next.searches]).toEqual([0, 1]);
  });

  it('tells the run to answer honestly and leaves one way on', () => {
    const hint = searchStreakHint({ searches: 4 });

    expect(hint).toContain('4. Suche');
    expect(hint).toContain('nicht gefunden');
    expect(hint).toContain('höchstens einmal nach');
    expect(hint).toContain('konkreten neuen Anhaltspunkt');
  });
});

describe('feature list lookups (#393)', () => {
  it('counts every call of the feature list, repeats included, and nothing else', () => {
    const ledger = new ToolCallLedger();
    const counts = [
      book(ledger, 'exo_features', '{}', 'Übersicht'),
      book(ledger, 'exo_search', '{"q":"Auswahl"}', 'Treffer'),
      book(ledger, 'exo_features', '{"query":"Auswahl"}', 'Auswahl'),
      book(ledger, 'exo_features', '{"query":"Auswahl"}', 'Auswahl'),
    ].map((verdict) => verdict.featureLookups);

    expect(counts).toEqual([1, 0, 2, FEATURE_LOOKUP_HINT_AT]);
  });

  it('names the tool definitions as where the answer stands', () => {
    const hint = featureLookupHint({ lookups: 3 });

    expect(hint).toContain('3. Abfrage der Funktionsliste');
    expect(hint).toContain('Werkzeugdefinitionen');
    expect(hint).toContain('exo_toolbox');
  });
});

describe('writeRepeatHint', () => {
  it('says the write changes nothing and names the archive tool and the toolbox', () => {
    const hint = writeRepeatHint({ name: 'exo_page_rename', times: 2 });

    expect(hint).toContain('2-mal');
    expect(hint).toContain('exo_page_archive');
    expect(hint).toContain('exo_toolbox');
  });
});

describe('repeatHint', () => {
  it('points at the earlier call and at the three ways to something new', () => {
    const hint = repeatHint({ name: 'exo_search', repeatOf: 3 });

    expect(hint).toContain('Aufruf 3');
    expect(hint).toContain('exo_page_block_read');
    expect(hint).toContain('exo_page_read');
  });
});

describe('describeToolLoop', () => {
  it('names the tools, their size and how much of it said nothing new', () => {
    const message = describeToolLoop({
      limit: 8,
      tallies: [
        { name: 'exo_search', calls: 14, repeats: 9, chars: 128_400 },
        { name: 'exo_page_read', calls: 4, repeats: 0, chars: 120_000 },
      ],
    });

    expect(message).toContain('8 Werkzeugrunden');
    expect(message).toContain('18 Aufrufe');
    expect(message).toContain('exo_search: 14 Aufrufe, 128.400 Zeichen, davon 9 ohne neuen Inhalt');
    expect(message).toContain('9 Aufrufe haben genau das geliefert');
    expect(message).toContain('exo_page_block_read');
  });

  it('leaves out the repetition sentence when nothing repeated', () => {
    const message = describeToolLoop({
      limit: 3,
      tallies: [{ name: 'exo_page_write', calls: 4, repeats: 0, chars: 40 }],
    });

    expect(message).not.toContain('ohne neuen Inhalt');
    expect(message).not.toContain('schon geliefert hatte');
  });

  it('lists five tools and counts the rest', () => {
    const message = describeToolLoop({
      limit: 6,
      tallies: Array.from({ length: 7 }, (_, index) => ({
        name: `exo_tool_${String(index)}`,
        calls: 7 - index,
        repeats: 0,
        chars: 10,
      })),
    });

    expect(message).toContain('exo_tool_4');
    expect(message).not.toContain('exo_tool_5');
    expect(message).toContain('und 2 weitere Werkzeuge');
  });

  it('says so when the limit stopped the run before a single call', () => {
    const message = describeToolLoop({ limit: 0, tallies: [] });

    expect(message).toContain('0 Werkzeugrunden');
    expect(message).toContain('kein einziger Werkzeugaufruf');
  });
});
