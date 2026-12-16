import { z } from 'zod';

import { type DecisionShadowReport, decisionShadowReportSchema } from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * What the decision engine's shadow records add up to (issue #108,
 * ADR-127), so an agent asked "would Jev have helped the search" or "how
 * many memories would the gate have lost" reads the same numbers an admin
 * does. Reading only, deployment admins only, which the API checks. On both
 * agent surfaces: the answer holds ids and numbers, never a query or a
 * transcript, and it is about the deployment rather than the run asking.
 */

function percent(value: number | null): string {
  return value === null ? 'n. v.' : `${Math.round(value * 1000) / 10} %`;
}

function money(microUsd: number): string {
  return `${(microUsd / 1_000_000).toFixed(4)} $`;
}

function latency(value: { p50: number; p95: number } | null): string {
  return value === null ? 'keine Messung' : `p50 ${value.p50} ms, p95 ${value.p95} ms`;
}

export function describeDecisionShadow(report: DecisionShadowReport): string {
  const { search, memory } = report;
  const lines = [
    `Entscheidungsmodell ${report.model}, letzte ${report.days} Tage. ` +
      `Notschalter ai.decisionsEnabled: ${report.engineEnabled ? 'an' : 'aus'}.`,
    '',
    `Suche (Schattenmodus): ${search.calls} Suchen, davon ${search.outcomes.decided} beantwortet, ` +
      `${search.outcomes.timeout} Zeitüberschreitungen, ${search.outcomes.error + search.outcomes.invalid} Fehler, ` +
      `${search.outcomes.unavailable} ohne Modell. Latenz ${latency(search.latencyMs)}, ` +
      `Kosten ${money(search.costMicroUsd)}${search.costUnknownCalls > 0 ? ` (+${search.costUnknownCalls} ohne Preis)` : ''}.`,
    `${search.hitsJudged} Treffer bewertet, ${search.hitsRelevant} relevant, ` +
      `${search.hitsWouldDrop} würden unter ${search.threshold} wegfallen; ` +
      `${search.keywordMatchesJudgedIrrelevant} von ${search.keywordMatches} wörtlichen Treffern hielt ` +
      `Jev für irrelevant (bleiben geschützt). Erster Treffer würde sich ${search.topHitWouldChange}-mal ändern.`,
  ];
  if (search.byRank.length > 0) {
    lines.push(
      `Relevant je Rang: ${search.byRank
        .map((slot) => `${slot.rank}: ${slot.relevant}/${slot.judged}`)
        .join(', ')}.`,
    );
  }
  lines.push(
    '',
    `Gedächtnis (Schattenmodus): ${memory.calls} Sitzungen gefragt, ${memory.sessions} mit Ergebnis ` +
      `der Zusammenfassung verglichen. Latenz ${latency(memory.latencyMs)}.`,
    `Würde überspringen: ${memory.wouldSkip} (${percent(memory.skipRate)}); davon ohne Erinnerung ` +
      `${memory.skipNothing} (gespart), mit Erinnerung ${memory.skipWritten} (verloren). ` +
      `Falsch-negativ-Quote ${percent(memory.falseNegativeRate)}.`,
    `Würde zusammenfassen und es kam nichts: ${memory.passNothing}. Einsparbar ` +
      `${money(memory.savableCostMicroUsd)}, das Gate selbst kostete ${money(memory.gateCostMicroUsd)}.`,
  );
  if (memory.skippedSample.length > 0) {
    lines.push('Zuletzt übersprungen (Stichprobe):');
    for (const sample of memory.skippedSample) {
      lines.push(
        `- ${sample.at.slice(0, 16)} p=${sample.probability?.toFixed(2) ?? 'n. v.'} ` +
          `${sample.distillOutcome}${sample.documentId === null ? '' : ` Seite ${sample.documentId}`}`,
      );
    }
  }
  return lines.join('\n');
}

const decisionShadowTool = defineTool({
  name: 'exo_decision_shadow',
  description:
    'Was das Entscheidungsmodell Jev im Schattenmodus gemessen hat: bei der Suche, ob die Treffer ' +
    'zur Anfrage passten (je Rang, mit den wörtlichen Treffern, die nie wegfallen dürfen), beim ' +
    'Gedächtnis, wie viele Sitzungen ein Vorfilter übersprungen hätte und wie viele davon doch eine ' +
    'Erinnerung ergaben. Dazu Latenz, Kosten, Konfidenz und Fehler. Ändert nichts; ein- und ' +
    'ausgeschaltet wird über die Einstellungen search.rerankShadow, memory.captureGateShadow und ' +
    'den Notschalter ai.decisionsEnabled. Nur Kennungen und Zahlen, keine Suchanfragen und keine ' +
    'Gesprächsinhalte. Braucht globale Administratorrechte.',
  inputSchema: z.object({
    days: z
      .number()
      .int()
      .min(1)
      .max(90)
      .optional()
      .describe('die letzten so vielen Tage; Standard 7'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'admin',
  mutating: false,
  async execute(client, input) {
    const report = await client.request({
      method: 'GET',
      path: '/api/admin/decisions',
      query: { days: input.days },
      responseSchema: decisionShadowReportSchema,
    });
    return { text: describeDecisionShadow(report), data: report };
  },
});

export const DECISION_SHADOW_TOOLS: readonly AnyToolDefinition[] = [decisionShadowTool];
