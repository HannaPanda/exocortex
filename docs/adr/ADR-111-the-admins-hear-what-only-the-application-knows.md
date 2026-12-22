# ADR-111: the admins hear what only the application knows

- Status: accepted
- Date: 2026-12-10

## Context

Issue #385 counted, in a month of worker logs, four kinds of background
trouble nobody was told about: 244 answers a subscription preset refused and
OpenRouter served instead (`ai.subscriptionFallback`, ADR-083), each paid
rather than covered by the flat rate; seven 403s saying the subscription does
not cover a model; five memory jobs that failed because the model did not
answer; 27 cells of an AI column refused because no provider served the
model any more. The server level (backups, disk, certificates) already
reports through Prometheus and Alertmanager; these are faults only the
application sees. Issue #384 had just built a path to the admins for the PDF
text engine (ADR-110): push as an occasion of ADR-052 and Telegram through
the calendar reminder's Hermes sender.

## Decision

**What happened is counted, not only logged.** `ChatCompletionsProvider`
takes an optional `AiOpsObserver` and tells it about a refusal that means
"no provider serves this model" (`ai_no_eligible_provider`), a 403 naming the
subscription's plan (`isPlanRefusal`), and every answer; `withFallback` tells
it about a turn the secondary answered, with what the answering provider
charged. The worker and the API hand one recorder (`createOpsRecorder` in
`packages/database`, structurally the same interface, because that package
imports no AI code) to every provider they build. It writes an `ops_event`
row (kind, model, cost, time) and nothing else: never a prompt, a page or an
answer. Memory capture and consolidation call it when they give up.

**A model nobody serves is a state on its row.** `ai_model.unavailableSince`
is set by the refusal and cleared by the model's next answer (the recorder
re-reads the marked slugs at most once a minute, so an answer costs no query).
The admin model list shows it as "derzeit nicht erreichbar".
`unavailableNotifiedAt` is cleared with it, so a model is announced once per
outage.

**Two cadences.** `notify-operations` runs every minute and sends what cannot
wait: a model the subscription does not cover, once per model and day (a
refusal in the last day without a notice in the last day), and a model
marked unreachable, once, claimed on `unavailableNotifiedAt`.
`send-operations-digest` runs at 19:00 UTC and sends what is not worth waking
anybody for, counted since the last summary and only when there was any: the
fallbacks with their summed cost (in US dollars, the currency OpenRouter
bills in, not a converted guess), and the failed memory jobs.

**One path to the admins, generalised from ADR-110.** `notifyAdmins` keeps
every notice as an `ops_notice` row (message key and facts, rendered per
reader through `opsNoticeWords`), pushes each to the admin devices that list
its occasion. Push is the one channel (see the amendment below). The occasions are `SUBSCRIPTION_FALLBACK`, `MODEL_NOT_COVERED`,
`MODEL_UNAVAILABLE` and `MEMORY_JOB` beside `EXTRACTION`: each a push kind of
its own, so an admin switches each off per device; the migration gave them to
the admins' existing devices, for the reason ADR-110 gave. `GET
/api/admin/ops-notices` and `exo_ops_notices` read the latest notices, admins
only, and the admin overview lists them. Events and notices are kept 90 days
(`prune-operations`).

Since issue #147 a fallback also keeps why it was needed
(`ops_event.refusalStatus`: the HTTP status, 0 for no answer at all). The same
route sums the last 30 days by reason (`fallbackReasons`), so "too many requests
at once" and "the quota is used up" can be told apart without the log.

## Consequences

- A fallback now costs one insert, and the evening summary says how many
  there were and what OpenRouter charged for them.
- A model announced as unreachable is announced again only after it answered
  once in between. There is no all-clear message: the mark in the model list
  disappearing is the all-clear.
- A refusal for a model that has no registry row is counted and, for a
  missing plan, announced, but cannot be marked in the list.
- Push is the only channel. An admin without a push device sees the notices
  in the admin overview and through `exo_ops_notices`, and nowhere else.

## Amendment (2026-12-10): no Telegram

The first version also sent every sweep's notices to Telegram as one message,
through the calendar reminder's Hermes sender. The worker never reached it:
the sender lives under `/home`, and the unit runs with `ProtectHome=true`
(ADR-082), so every attempt ended in a warning in the log. The decision was
to keep the hardening and drop the channel rather than build a relay outside
the unit: `notifyAdmins` stores the notice and pushes it, nothing more, and
the maintenance context carries no notifier any longer.
