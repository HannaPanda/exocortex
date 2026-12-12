// Folds the raw attempts of both variants into one table and a sanitized
// results file (no answers, ids, links or correlation ids).
// usage: node summarize.mjs [resultsDir]
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] ?? new URL('./results/', import.meta.url).pathname);
const rows = [];
for (const file of fs.readdirSync(dir).filter((f) => /^(a|b)-.*\.json$/.test(f))) {
  const data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const variant = file.startsWith('a-') ? 'A eXocortex-Loop' : `B Strands (${file.split('-')[1]})`;
  for (const a of data.attempts ?? []) {
    const m = a.metrics ?? {};
    const model = a.variant?.modelSlug ?? data.modelSlug;
    rows.push({
      variant,
      provider: model.startsWith('cline-pass/') ? 'Cline Pass' : 'OpenRouter',
      case: a.caseName.replace(/^S376 /, ''),
      repetition: a.repetition,
      outcome: a.outcome,
      runStatus: m.runStatus,
      turns: m.turns,
      toolCalls: m.toolCalls,
      failedToolCalls: m.failedToolCalls,
      inputTokens: m.inputTokens,
      cachedInputTokens: m.cachedInputTokens,
      outputTokens: m.outputTokens,
      durationMs: m.durationMs,
      costMicroUsd: m.costMicroUsd,
      costSource: file.startsWith('a-')
        ? 'run row (provider or price list)'
        : 'price list, uncached upper bound',
      failedChecks:
        a.failed ?? (a.assertions ?? []).filter((x) => x.passed === false).map((x) => x.id) ?? [],
      tools: m.tools,
      callErrors: (a.callErrors ?? []).map((e) =>
        e.replace(/\s*\[Vorgang [^\]]*\]/g, '').slice(0, 160),
      ),
    });
  }
}
fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(rows, null, 2));

const groups = new Map();
for (const r of rows) {
  const key = `${r.case}|${r.provider}|${r.variant}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(r);
}
const mean = (xs) => xs.reduce((s, x) => s + (x ?? 0), 0) / xs.length;
const span = (xs) => `${Math.min(...xs)}–${Math.max(...xs)}`;
console.log(
  '| Fall | Anbieter | Variante | bestanden | Tool-Calls (Spanne) | fehlgeschl. Calls | Runden | Input-Tokens Ø | davon Cache Ø | Output Ø | Laufzeit Ø s | Kosten Ø µ$ |',
);
console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const [key, rs] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
  const [c, provider, variant] = key.split('|');
  const passed = rs.filter((r) => r.outcome === 'passed').length;
  console.log(
    `| ${c} | ${provider} | ${variant} | ${passed}/${rs.length} | ${mean(rs.map((r) => r.toolCalls)).toFixed(1)} (${span(rs.map((r) => r.toolCalls))}) | ${mean(rs.map((r) => r.failedToolCalls)).toFixed(1)} | ${mean(rs.map((r) => r.turns)).toFixed(1)} | ${Math.round(mean(rs.map((r) => r.inputTokens)))} | ${Math.round(mean(rs.map((r) => r.cachedInputTokens)))} | ${Math.round(mean(rs.map((r) => r.outputTokens)))} | ${(mean(rs.map((r) => r.durationMs)) / 1000).toFixed(1)} | ${Math.round(mean(rs.map((r) => r.costMicroUsd)))} |`,
  );
}
