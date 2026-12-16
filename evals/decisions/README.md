# Prüfsatz für das Entscheidungsmodell im Schattenmodus (#108)

`v1.json` ist der Prüfsatz für die beiden Fragen, die Jev im Schattenmodus
gestellt bekommt (ADR-127): passt ein Suchtreffer zur Anfrage, und lohnt sich
das Zusammenfassen einer beendeten Sitzung. Alle Fälle sind ausgedacht, nichts
stammt aus einem echten Arbeitsbereich.

## Aufbau

| Teil     | Feld         | Bedeutung                                                                                                                                                              |
| -------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search` | `kind`       | `ambiguous_short`, `german_terms`, `similar_titles`, `embedding_only`, `exact_fulltext`                                                                                |
| `search` | `hits`       | was eine Suche gezeigt haben könnte: Titel und Ausschnitt, `<mark>` wie beim Volltext. `relevant` ist `true`, `false` oder `null` (beides vertretbar, zählt nicht mit) |
| `memory` | `worth`      | ob die Sitzung etwas enthält, das eine spätere Sitzung braucht                                                                                                         |
| `memory` | `transcript` | im Format des Claude-Code-Hooks (`user:` und `assistant:`, durch Leerzeilen getrennt)                                                                                  |

Ausführen (vorher `pnpm --filter @exocortex/ai build`):

    node scripts/decision-eval.mjs
    node scripts/decision-eval.mjs --json /tmp/decision-eval.json

Jede Antwort steht mit Latenz und Preis in `results/jev-answers.json`, nach
dem Hash von Modell, Zustand und Fragen. Ein zweiter Lauf kostet nichts; nur
neue Fälle oder geänderte Fragen werden gefragt. Der ganze Satz kostete am
2026-12-16 etwa 0,001 $.

## Wer eine Frage ändert, misst neu

Die Fragen stehen in `packages/ai/src/decision-shadow.ts`.
`apps/worker/src/decision-eval.test.ts` wird rot, sobald ein Fall unter den
aktuellen Fragen und dem gepinnten Modell keine Antwort hat, oder sobald die
gespeicherte Messung einen relevanten Treffer aussortieren oder eine
merkenswerte Sitzung überspringen würde. Die neuen Antworten gehören in
denselben Commit wie die geänderte Frage.
