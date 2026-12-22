# ADR-142: An invited account says yes before it is a member

Status: accepted
Date: 2026-12-21
Issue: #442 (invite an account that exists into a workspace)
Builds on ADR-025, ADR-029, ADR-044, ADR-052.

## Context

An invitation (issue #3) created an account and nothing else. An address that
had one was refused with `invitation_email_taken`, so nobody could bring a
second person into a second workspace, and the refusal told every workspace
owner whether an address had an account here. The invitation page said the same
to whoever held the link, and the inviter holds it.

## Decision

1. **One invitation for both cases.** A workspace invitation to an address with
   an account is issued, mailed, listed and answered exactly like one without.
   The preview behind the link no longer says that an account exists. A failed
   mail is reported either way, so the mail always goes, and the push to the
   account's devices is not awaited.
2. **Membership needs the person's yes, and the link from the mail.** The
   invited account sees the open invitations to its address
   (`GET /api/me/invitations`, empty for a credential confined to pages or to
   one workspace) on `/wartet` and answers on the page the link in
   the mail opens (`POST /api/me/invitations/accept` and `/decline`, the token in
   the body). The address of the account is not enough: an account may have been
   created with a link its inviter handed over, so it proves no mailbox. Only a
   browser session may answer (`invitation_browser_only`); an agent reads them
   with `exo_invitation_list` and `received`.
3. **The claim decides.** Accepting is one conditional update: this token,
   addressed to this account, not accepted, declined, withdrawn or expired, the workspace not
   archived. Everything else is `not_found`, a stranger's invitation included.
   Somebody who became a member meanwhile keeps the role they have.
4. **Never a global role.** An invitation that would grant one, or that names no
   workspace, is still refused for an existing account; only a global admin can
   issue it, and an admin sees the account list.
5. **One open invitation per address and workspace.** Before, a new one withdrew
   those of every other workspace too. When a global admin issues or resends
   one, the address's open ones without a workspace or with a global role go as
   well: only a global admin grants those, so a mistaken one ends when the
   right one goes out. Sending an older one again withdraws the
   newer, a member gets none, and joining ends whatever is still open.

After joining, the person's connections are replaced (ADR-029), because one
opened under a page share of that workspace was authorized with less.

## Consequences

- `invitation_already_member` tells an inviter that the person is in this
  workspace already. The inviter sees the member list, so it says nothing new.
- Redeeming the link with a name and a password still ends in
  `invitation_email_taken` when the address has an account. It costs the
  inviter the invitation when there is none, and it is visible to them as an
  account they created; a silent answer there would leave the invited person
  without an explanation.
- `acceptedById` is no longer unique, and `declinedAt` is a column. Sending a
  declined invitation again reopens it.
