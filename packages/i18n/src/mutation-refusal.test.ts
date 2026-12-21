import { describe, expect, it } from 'vitest';

import { type MutationRefusalDetail, untrustedRefusalDetail } from '@exocortex/contracts';

import { serverTranslator } from './catalog.js';
import { renderMutationRefusal } from './mutation-refusal.js';

const german = serverTranslator('de', 'diagnostics', 'Europe/Berlin');

describe('renderMutationRefusal', () => {
  it('names a call of this run by number and tool, and only the ways it was given', () => {
    const detail: MutationRefusalDetail = {
      key: 'untrustedContext',
      args: {
        tool: 'exo_page_write',
        sources: [{ via: 'tool_call', origin: 'web', tool: 'exo_web_fetch', call: 2, count: 3 }],
        moreSources: 0,
        ways: ['propose', 'do_it_yourself'],
      },
    };
    expect(renderMutationRefusal(german, detail).split('\n')).toEqual([
      expect.stringContaining('Der Aufruf exo_page_write wurde abgelehnt'),
      'Woher die Sperre kommt:',
      '- Aus diesem Lauf: Aufruf 2 (exo_web_fetch) hat Inhalt aus dem Web gelesen, danach noch 2 Aufrufe dieses Werkzeugs.',
      'Was jetzt geht:',
      '- Als Vorschlag einreichen: ein Mensch prüft die Änderung und übernimmt sie.',
      '- Selbst eintragen: die Person nimmt die Änderung selbst vor.',
    ]);
  });

  it('names an earlier message of the conversation with its time, in the reader zone', () => {
    const detail = untrustedRefusalDetail({
      toolName: 'exo_page_patch',
      untrustedOrigins: ['attachment'],
      marks: [
        {
          via: 'conversation',
          origin: 'attachment',
          message: 'tool_answer',
          tool: 'exo_attachment_read_text',
          at: '2026-12-20T09:14:00.000Z',
          count: 1,
        },
      ],
      proposalsReachable: true,
      chat: true,
    });
    const text = renderMutationRefusal(german, detail);
    expect(text).toContain(
      'Aus dem Verlauf dieser Unterhaltung: eine Antwort von exo_attachment_read_text vom ' +
        '20. Dez. 2026, 10:14, mit Inhalt aus einem hochgeladenen Dokument.',
    );
    expect(text).toContain('Eine neue Unterhaltung beginnen');
    expect(text).toContain('Als Vorschlag einreichen');
  });

  it('names a work item and a part of the prompt, and counts what it does not list', () => {
    const detail: MutationRefusalDetail = {
      key: 'untrustedContext',
      args: {
        tool: 'external',
        sources: [
          { via: 'work_item', origin: 'web', at: '2026-12-20T09:14:00.000Z', count: 1 },
          { via: 'context', origin: 'calendar', part: 'open_page', count: 1 },
        ],
        moreSources: 2,
        ways: ['do_it_yourself'],
      },
    };
    const lines = renderMutationRefusal(german, detail).split('\n');
    expect(lines).toContain(
      '- Aus dem Auftrag: er gibt Text weiter, den ein früherer Lauf nach Inhalt aus dem Web ' +
        'geschrieben hat (Nachricht vom 20. Dez. 2026, 10:14).',
    );
    expect(lines).toContain(
      '- Aus diesem Lauf: die geöffnete Seite enthält Inhalt aus einem verbundenen Kalender.',
    );
    expect(lines).toContain('- Dazu kommen 2 weitere Quellen.');
    expect(lines.filter((line) => line.startsWith('- ') && line.includes('Vorschlag'))).toEqual([]);
  });
});
