import { z } from 'zod';

import {
  type AiRunAutonomyReview,
  type AiRunInspection,
  aiRunInspectionSchema,
  type AiRunTimelineEntry,
  idSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

import { formatMicroUsd, STATUS_LABEL } from './ai-runs.js';

/** German name of each part of a prompt, in the order a run assembles them. */
const SECTION_LABEL: Record<string, string> = {
  base_prompt: 'Grund-Prompt',
  formatting: 'Antwortformat',
  trust_rules: 'Vertrauensregeln',
  always_rules: 'Regelseiten (immer)',
  on_demand_rules: 'Regeln auf Anfrage',
  invoked_rules: 'Aufgerufene Regeln',
  open_page: 'Geöffnete Seite',
  pinned_sources: 'Angeheftete Quellen',
  linked_pages: 'Seiten aus den Nachrichten',
  closing: 'Arbeitsbereich und Datum',
  agent_role: 'Agentenrolle',
  write_mode: 'Schreibmodus',
  reply_language: 'Antwortsprache',
  images: 'Bildbeschreibungen',
  conversation_summary: 'Zusammenfassung früherer Nachrichten',
  conversation_user: 'Nachrichten der Person',
  conversation_assistant: 'Frühere Antworten',
  conversation_tool: 'Frühere Werkzeugergebnisse',
  tool_schemas: 'Werkzeugbeschreibungen',
};

function seconds(ms: number | null): string {
  return ms === null ? '' : ` (${(ms / 1000).toFixed(1)} s)`;
}

type TimelineEntryOf<K extends AiRunTimelineEntry['kind']> = Extract<
  AiRunTimelineEntry,
  { kind: K }
>;

/**
 * Input, its cached part, output and the thinking inside it, as the provider
 * reported them (issue #392). The rest of the output is derived, and an
 * unreported reasoning figure is said to be unknown rather than shown as 0.
 */
export function describeTokens(figures: {
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens?: number | null;
}): string {
  const { inputTokens, cachedInputTokens, outputTokens } = figures;
  const reasoning = figures.reasoningTokens ?? null;
  const cached =
    inputTokens === null || cachedInputTokens === null
      ? ''
      : ` (davon ${String(cachedInputTokens)} aus dem Cache)`;
  const thinking =
    outputTokens === null
      ? ''
      : reasoning === null
        ? ' (Reasoning nicht gemeldet)'
        : ` (davon ${String(reasoning)} Reasoning, ${String(outputTokens - reasoning)} übrige Ausgabe)`;
  return (
    `${String(inputTokens ?? '?')} Tokens hinein${cached}, ` +
    `${String(outputTokens ?? '?')} hinaus${thinking}`
  );
}

function renderTurn(entry: TimelineEntryOf<'turn'>): string {
  const servedBy = entry.servedBy === null ? '' : ` über ${entry.servedBy}`;
  const failure = entry.failureCode === null ? '' : `, Fehler ${entry.failureCode}`;
  const prompt =
    entry.prompt === undefined
      ? ''
      : `, gesendet: ${String(entry.prompt.toolsOffered)} Werkzeuge mit ` +
        `${String(entry.prompt.toolSchemaChars)} Zeichen, ` +
        `${String(entry.prompt.toolResultChars)} Zeichen Werkzeugergebnisse`;
  return (
    `Modellrunde ${String(entry.index)}: ${entry.model}${servedBy}, ` +
    `${describeTokens(entry)}${prompt}, ` +
    `Ende ${entry.finishReason}${failure}`
  );
}

function percent(part: number, whole: number): string {
  return whole === 0 ? '0 %' : `${String(Math.round((part / whole) * 100))} %`;
}

/**
 * Where the input went over the whole run (issue #393): every turn sends the
 * prompt again, so this is what the token figure above is made of.
 */
export function describeInputComposition(
  composition: AiRunInspection['summary']['inputComposition'],
  turns: number,
): string | null {
  if (composition === null) return null;
  const parts = [
    ['Werkzeugbeschreibungen', composition.toolSchemaChars],
    ['Werkzeugergebnisse', composition.toolResultChars],
    ['Systemprompt und Hinweise', composition.systemChars],
    ['Gespräch', composition.conversationChars],
  ] as const;
  const total = parts.reduce((sum, [, chars]) => sum + chars, 0);
  const lines = [
    `Eingabe über ${String(composition.turns)} von ${String(turns)} Modellrunden: ` +
      `${String(total)} Zeichen, jede Runde schickt alles davor noch einmal`,
    ...parts.map(
      ([label, chars]) => `- ${label}: ${String(chars)} Zeichen (${percent(chars, total)})`,
    ),
  ];
  if (composition.toolSchemaDomains.length > 0) {
    lines.push(
      `- Werkzeugbeschreibungen nach Bereich (größte Runde: ${String(composition.maxToolsOffered)} ` +
        `Werkzeuge, ${String(composition.maxToolSchemaChars)} Zeichen): ` +
        composition.toolSchemaDomains
          .map(
            (part) =>
              `${part.domain} ${percent(part.chars, composition.toolSchemaChars)} ` +
              `(${String(part.tools)} Werkzeuge)`,
          )
          .join(', '),
    );
  }
  return lines.join('\n');
}

function renderToolCall(entry: TimelineEntryOf<'tool_call'>): string {
  const notes = [
    `${String(entry.resultChars)} Zeichen`,
    ...(entry.untrustedOrigin === null ? [] : [`Fremdinhalt (${entry.untrustedOrigin})`]),
    ...(entry.resultTruncated ? ['gekürzt'] : []),
    ...(entry.repeated ? ['Wiederholung'] : []),
    ...(entry.pausedRun ? ['pausiert den Lauf'] : []),
    ...(entry.source === undefined ? [] : [`Quelle ${describeSource(entry)}`]),
    ...(entry.afterSources === undefined
      ? []
      : [`nach Quelle ${entry.afterSources.map(String).join(', ')}`]),
    ...(entry.review === undefined ? [] : [describeReview(entry.review)]),
  ];
  const target = entry.target === null ? '' : ` → ${entry.targetTitle ?? entry.target}`;
  const line = `${entry.toolName} ${entry.status}${target}, ${notes.join(', ')}`;
  // Why a write was refused and what was left to do (issue #428), as the API
  // rendered it for the reader; the facts behind it are in `data`.
  if (entry.refusalText === undefined) return line;
  return [line, ...entry.refusalText.split('\n').map((text) => `    ${text}`)].join('\n');
}

const REVIEW_WORDS: Record<AiRunAutonomyReview['verdict'], string> = {
  passed: 'zweite Prüfung: geschrieben',
  doubted: 'zweite Prüfung: Zweifel',
  unavailable: 'zweite Prüfung: keine Antwort',
  limit: 'zweite Prüfung: Grenze des Laufs erreicht',
  policy: 'zweite Prüfung: Arbeitsbereich legt immer vor',
};

/** The second reviewer's verdict on a granted write (issue #397), and the proposal it became. */
function describeReview(review: AiRunAutonomyReview): string {
  const proposal =
    review.changesetId === undefined ? '' : `, als Vorschlag ${review.changesetId} vorgelegt`;
  return `${REVIEW_WORDS[review.verdict]}${proposal}`;
}

/** A source as facts (issue #397): its number, then address, file and pages, or server. */
export function describeSource(entry: TimelineEntryOf<'tool_call'>): string {
  const source = entry.source;
  if (source === undefined) return '';
  const pages =
    source.fromPage === undefined || source.fromPage === null
      ? ''
      : source.toPage === undefined || source.toPage === null || source.toPage === source.fromPage
        ? `, Seite ${String(source.fromPage)}`
        : `, Seiten ${String(source.fromPage)}–${String(source.toPage)}`;
  const place =
    source.url ??
    (source.attachmentId === undefined
      ? undefined
      : `Datei ${entry.sourceFilename ?? source.attachmentId}${pages}`) ??
    (source.server === undefined ? undefined : `MCP-Server ${source.server}`) ??
    (source.urls === undefined ? undefined : `Suche (${source.urls.slice(0, 3).join(', ')})`) ??
    source.origin;
  return `${String(source.index)}: ${place}`;
}

type AiRunToolRoutingEntry = TimelineEntryOf<'tool_routing'>;

const ROUTING_DECIDER: Record<AiRunToolRoutingEntry['decider'], string> = {
  jev: 'Jev',
  keywords: 'Schlüsselwörter',
  fallback: 'Schlüsselwörter als Rückfall',
};

/** Who chose the first tool offer, and what came of it (issue #206). */
function renderToolRouting(entry: AiRunToolRoutingEntry): string {
  const notes = [
    ...(entry.fallbackReason === null ? [] : [`Grund: ${entry.fallbackReason}`]),
    ...(entry.carried.length === 0 ? [] : [`übernommen: ${entry.carried.join(', ')}`]),
    ...(entry.signals.length === 0 ? [] : [`Seite: ${entry.signals.join(', ')}`]),
  ];
  return (
    `Werkzeuge gewählt von ${ROUTING_DECIDER[entry.decider]}: ${entry.domains.join(', ')}` +
    (notes.length === 0 ? '' : ` (${notes.join('; ')})`)
  );
}

type AiRunConnectionEntry = Extract<AiRunTimelineEntry, { kind: 'connection' }>;

const CONNECTION_SCOPE: Record<AiRunConnectionEntry['scope'], string> = {
  USER: 'eigene',
  WORKSPACE: 'Arbeitsbereich',
  SYSTEM: 'Installation',
};

/** Which connection paid (issue #406); its name only for its owner. */
function renderConnection(entry: AiRunConnectionEntry): string {
  const name = `${entry.label ?? entry.provider} (${CONNECTION_SCOPE[entry.scope]})`;
  if (entry.step === 'companion') {
    return entry.leftOut === true
      ? 'nebenbei (Werkzeugwahl, Bilder, Prüfung): weggelassen, keine Verbindung durfte das bezahlen'
      : `nebenbei (Werkzeugwahl, Bilder, Prüfung) bezahlt über: ${name}`;
  }
  if (entry.step === 'fallback') {
    const model = entry.model === null ? '' : `, Modell ${entry.model}`;
    return `eingesprungen: ${name}, nachdem ${entry.fromProvider ?? '?'} mit ${entry.status ?? 'keiner Antwort'} abgelehnt hat${model}`;
  }
  const fallbacks = entry.fallbacks === 0 ? '' : `, ${entry.fallbacks} können einspringen`;
  return `Verbindung: ${name}, ${entry.reason}${fallbacks}`;
}

const PAYER: Record<string, string> = {
  WORKSPACE: 'der Arbeitsbereich',
  SYSTEM: 'die Installation',
};

const ROUTING_REASON: Record<string, string> = {
  policy: 'nach der Regel für den Zweck',
  explicit: 'ausdrücklich gewählt (eigene Reihenfolge oder angeheftete Verbindung)',
  personal_fallback: 'aus der eigenen Reihenfolge eingesprungen',
  subscription_fallback: 'OpenRouter desselben Kostenträgers nach Ablehnung des Abos',
};

/** Who paid and why (issue #406, stage 4): facts, a person's own connection named to them alone. */
function describeBilling(billing: AiRunInspection['billing']): string {
  if (billing.scope === null)
    return `Bezahlt von: nicht festgehalten (Anbieter ${billing.provider})`;
  const payer =
    billing.scope === 'USER'
      ? billing.paidByReader
        ? 'du, über deine eigene Verbindung'
        : 'die Person, die gefragt hat, über ihre eigene Verbindung'
      : (PAYER[billing.scope] ?? billing.scope);
  const connection =
    billing.label === null
      ? ''
      : `, Verbindung „${billing.label}“${billing.connectionId === null ? '' : ` (${billing.connectionId})`}`;
  const reason =
    billing.routingReason === null
      ? ''
      : `, Grund: ${ROUTING_REASON[billing.routingReason] ?? billing.routingReason}`;
  const steps =
    billing.fallbackSteps === 0 ? '' : `, ${String(billing.fallbackSteps)} Mal eingesprungen`;
  return `Bezahlt von: ${payer}${connection}${reason}${steps}, Anbieter ${billing.provider}`;
}

/** One line per step, relative to the run's creation. */
function renderEntry(entry: AiRunTimelineEntry, origin: number): string {
  const offset = `+${((Date.parse(entry.at) - origin) / 1000).toFixed(1)} s`;
  const took = seconds(entry.durationMs);
  switch (entry.kind) {
    case 'created':
      return `${offset} angelegt`;
    case 'started':
      return `${offset} gestartet`;
    case 'context':
      return `${offset} Kontext zusammengestellt: ${String(entry.chars)} Zeichen, ~${String(entry.estimatedTokens)} Tokens`;
    case 'compaction':
      return `${offset} Verlauf verdichtet: ${String(entry.summarizedMessages)} Nachrichten${took}`;
    case 'turn':
      return `${offset} ${renderTurn(entry)}${took}`;
    case 'tool_call':
      return `${offset} ${renderToolCall(entry)}${took}`;
    case 'truncation_retry':
      return `${offset} am Ausgabelimit abgeschnitten, Versuch ${String(entry.attempt)}`;
    case 'tool_routing':
      return `${offset} ${renderToolRouting(entry)}${took}`;
    case 'connection':
      return `${offset} ${renderConnection(entry)}`;
    case 'attention_raised':
      return `${offset} Rückfrage gestellt: ${entry.title}${entry.blocking ? ' (blockierend)' : ''}`;
    case 'attention_settled':
      return `${offset} Rückfrage erledigt (${entry.status})`;
    case 'changeset':
      return `${offset} Änderungsvorschlag: ${entry.title} (${entry.status})`;
    case 'work_checkpoint':
      return `${offset} Arbeitsstand festgehalten (${entry.trigger})`;
    case 'resumed_from':
      return `${offset} setzt Lauf ${entry.runId} fort`;
    case 'resumed_as':
      return `${offset} fortgesetzt in Lauf ${entry.runId}`;
    case 'finished':
      return `${offset} beendet: ${STATUS_LABEL[entry.status]}${entry.errorCode === null ? '' : ` (${entry.errorCode})`}${took}`;
  }
}

function renderInspection(inspection: AiRunInspection): string {
  const { run, summary } = inspection;
  const origin = Date.parse(run.createdAt);
  const cost =
    summary.providerCostMicroUsd !== null
      ? formatMicroUsd(summary.providerCostMicroUsd)
      : summary.estimatedCostMicroUsd !== null
        ? `${formatMicroUsd(summary.estimatedCostMicroUsd)} (geschätzt)`
        : 'unbekannt';
  const sections: string[] = [
    [
      `Lauf ${run.id}: ${STATUS_LABEL[run.status]}, Modell ${run.model}`,
      `Dauer: ${summary.durationMs === null ? 'unbekannt' : `${(summary.durationMs / 1000).toFixed(1)} s`}, ` +
        `Modellrunden: ${String(summary.turns)}, Werkzeugaufrufe: ${String(summary.toolCalls)} ` +
        `(${String(summary.failedToolCalls)} nicht erfolgreich)`,
      `Anbieter: ${summary.providers.length === 0 ? 'nicht gemeldet' : summary.providers.join(', ')}` +
        `, Wechsel: ${String(summary.providerSwitches)}`,
      `Tokens: ${describeTokens(summary)}, Kosten: ${cost}`,
      describeBilling(inspection.billing),
      `Schreibmodus: ${inspection.policy.writeMode ?? 'nicht festgehalten'}` +
        (inspection.policy.autonomousPages.length === 0
          ? ''
          : `, selbstständig freigegeben: ${inspection.policy.autonomousPages
              .map((page) => `${page.title ?? '(nicht sichtbar)'} (id: ${page.id})`)
              .join(', ')}`) +
        (inspection.policy.autonomousSubtrees.length === 0
          ? ''
          : `, selbstständig freigegebene Bereiche mit Unterseiten: ${inspection.policy.autonomousSubtrees
              .map((page) => `${page.title ?? '(nicht sichtbar)'} (id: ${page.id})`)
              .join(', ')}; neue Seiten angelegt: ${String(
              inspection.policy.autonomousPagesCreated,
            )}`),
      `Korrelations-ID: ${inspection.trace.correlationId ?? 'keine'}` +
        `${inspection.trace.traceId === null ? '' : `, Trace-ID: ${inspection.trace.traceId}`}`,
    ].join('\n'),
  ];
  if (!inspection.recorded) {
    sections.push('Für diesen Lauf wurde kein Ablauf aufgezeichnet (älter als der Run Inspector).');
  }
  const composition = describeInputComposition(summary.inputComposition, summary.turns);
  if (composition !== null) sections.push(composition);
  if (inspection.context !== null) {
    sections.push(
      [
        `Kontext vor der ersten Runde: ${String(inspection.context.chars)} Zeichen, ~${String(inspection.context.estimatedTokens)} Tokens`,
        ...inspection.context.sections.map((section) => {
          const named = section.sources
            .map((source) => source.title ?? source.documentId ?? source.savedQueryId)
            .filter((name): name is string => name !== null);
          return (
            `- ${SECTION_LABEL[section.key] ?? section.key}: ${String(section.chars)} Zeichen` +
            `${section.truncated ? ', gekürzt' : ''}${named.length === 0 ? '' : ` (${named.join(', ')})`}`
          );
        }),
      ].join('\n'),
    );
  }
  const carried = inspection.context?.carriedForeignOrigins ?? [];
  if (carried.length > 0) {
    sections.push(
      `Fremdinhalt aus früheren Läufen dieses Chats (${carried.join(', ')}): ` +
        'galt von Anfang an als gelesen.',
    );
  }
  if (inspection.toolResults.length > 0) {
    sections.push(
      [
        'Werkzeugergebnisse im Lauf:',
        ...inspection.toolResults.map(
          (entry) =>
            `- ${entry.origin === 'internal' ? 'aus diesem Arbeitsbereich' : `Fremdinhalt (${entry.origin})`}: ` +
            `${String(entry.calls)} Aufrufe, ${String(entry.chars)} Zeichen`,
        ),
      ].join('\n'),
    );
  }
  sections.push(
    ['Ablauf:', ...inspection.timeline.map((entry) => renderEntry(entry, origin))].join('\n'),
  );
  if (inspection.eventsCapped) sections.push('Hinweis: Die Aufzeichnung hat ihr Limit erreicht.');
  return sections.join('\n\n');
}

/**
 * The run inspector as a tool (issue #145, ADR-073). `mcp` only for the same
 * reason as `exo_ai_run_get`: the built-in AI is what it reads.
 */
export const aiRunInspectTool: AnyToolDefinition = defineTool({
  name: 'exo_ai_run_inspect',
  description:
    'Zeigt, was ein KI-Lauf getan hat und woraus sein Kontext bestand: Zeitleiste mit ' +
    'Modellrunden (Modell, Anbieter, Tokens samt Cache und gemeldetem Reasoning, Kosten), ' +
    'Werkzeugaufrufen (Ziel, Dauer, Ergebnis, ' +
    'Fremdinhalt), Rückfragen, Fortsetzungen und Vorschlägen, dazu die Zusammensetzung des ' +
    'Prompts nach Teilen und Quellen, wohin die Eingabe über alle Runden ging (Werkzeug' +
    'beschreibungen nach Bereich, Werkzeugergebnisse, Systemprompt, Gespräch) sowie ' +
    'Korrelations- und Trace-ID. Enthält nie Prompt- ' +
    'oder Antworttext.',
  inputSchema: z.object({ runId: idSchema }),
  surfaces: ['mcp'],
  domain: 'chats',
  mutating: false,
  async execute(client, input) {
    const inspection = await client.request({
      method: 'GET',
      path: `/api/ai/runs/${input.runId}/inspection`,
      responseSchema: aiRunInspectionSchema,
    });
    return { text: renderInspection(inspection), data: inspection };
  },
});
