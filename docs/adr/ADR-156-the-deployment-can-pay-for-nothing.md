# ADR-156: the deployment can pay for nothing

- Status: accepted
- Date: 2026-12-23
- Extends: ADR-129, ADR-091, ADR-020

## Context

ADR-129 gave every model call a purpose, and every purpose an order of scopes that
ends at the deployment. That is right for a household: whoever has no key of their
own runs on the operator's. It is wrong for an installation that serves independent
groups. There the operator would pay for them and, more important, be the contract
partner of the provider that sees their content, without anybody having noticed.

Leaving the key out of the environment is no answer. Calls then fail as an outage
at the provider, background work retries, and nobody is told that a key of their own
would solve it. A single workspace cannot leave it out at all.

## Decision

**One switch, `ai.deploymentKeyAllowed`, on by default.** It is workspace-scoped
and clamped by the deployment (ADR-023): a workspace may switch it off for itself
and never on against the installation. An update changes nothing.

**It acts in the resolver and nowhere else.** `resolveInferenceConnection` takes
`SYSTEM` out of the policy it is about to use, whoever wrote that policy. The 34
entry points are not asked to remember it, and a new one cannot forget it. A
connection named by its id is refused the same way.

**Background work is paid by the workspace, never by a person.** Its policy is
`SYSTEM` alone, so taking that out would leave nothing. The content belongs to the
workspace, so its own connection steps in, and only while the switch is off: with it
on, background work stays where it was. A person's key is not used, because their
colleagues' uploads would be spending it without them asking (agreed with the
operator on 2026-12-23).

**Without a key, work rests.** It is neither an error nor an outage: one `info` line,
no retry, no notice to the admins. Search answers from full text, and a file nobody
screened stays foreign (ADR-096), which is the safe side of that question. What each
job does is written down in `docs/background-jobs.md`.

**What runs on this host goes on.** Docling, the office converter, a `local/…`
embedding model, SearXNG and Steel have no account with anybody.

**The refusal has a name.** `deployment_key_not_allowed` in the resolver,
`own_key_required` where a person pressed a button, `ai_own_key_required` from the
API. Every one of them says where a key is entered. "Unavailable" would send people
to the admin, who cannot help here.

## Consequences

- A workspace's connection is now released for the background purposes. The migration
  adds them to existing rows. That alone moves no call.
- Embeddings are requested per workspace, because each may have another payer. The
  vector space is the model's, not the account's, so the index stays one.
- A search across several workspaces is embedded only when all of them have somebody
  to pay. One of them pays, and it is one whose own key does.
- ElevenLabs has no workspace scope, so reading aloud needs the person's own
  connection in this mode.
- The model menu still lists models nobody here can pay for. The refusal explains it.
- Mail relay, push services and Telegram are untouched: they are the operator's
  contracts in every mode and have switches of their own.

## Alternatives

- **No key in the environment.** Discussed above: it looks like a fault, and it is not
  a choice one workspace can make.
- **Let the owner's personal key pay for background work.** Rejected: ADR-129 promises
  that a person's key is spent only on what that person asked for.
- **Fail closed on unscreened files.** Unnecessary: foreign is already the strict
  answer, and refusing to read them would take away the file, not the risk.
