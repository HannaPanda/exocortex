# ADR-138: A native app signs in as a device, with a narrow token

Status: accepted
Date: 2026-12-20
Issue: #434 (sign-in for the native Android app)
Builds on ADR-018, ADR-029, ADR-044, ADR-068, ADR-070, ADR-120, ADR-137.

## Context

The Android app (`HannaPanda/exocortex-android`) needs a credential it gets
by itself, without the person copying a token out of the settings, and
without the person typing their password into the app. Three things existed:

- the browser's cookie session, which a native app would have to imitate,
  password form included;
- the OAuth server for remote MCP clients (`@better-auth/mcp`, ADR-018),
  whose tokens are JWTs audience-bound to `/api/mcp` and accepted nowhere
  else, behind open dynamic client registration;
- `exo_` API tokens, accepted by the REST API, made by hand, and with
  `write` far wider than a chat app needs.

A pairing code like the Telegram link's would have been simpler, but gives
neither a short-lived token nor a rotating refresh token.

The better-auth OAuth provider can rotate refresh tokens and detects a reused
one. Its family, though, is everything one client holds for one person, so a
replay on one phone would sign out every phone; its access tokens are JWTs
nobody can revoke before they expire; it knows no device; and its consent
page and registration rules are the MCP flow's, which a change for the app
must not touch.

## Decision

1. **A server of its own, narrow, in `packages/auth` and `apps/api`.** The
   authorization code flow with PKCE (`S256` only) for a fixed list of
   first-party clients in code (`APP_OAUTH_CLIENTS`), no client secret, no
   dynamic registration. Today one client, `exocortex-android`, with two
   redirect URIs: the private-use schemes of RFC 8252 §7.1 for the release
   and the debug build. A redirect is compared whole. The MCP server is left
   exactly as it was; an integration test holds its flow.

2. **The person says yes in the browser.** The authorization endpoint is the
   page `/app-verbinden`. It sends a signed-out person through `/anmelden`
   and back, names the app and the device name the app sent, says what the
   app may and may not do, and issues a code only on a click
   (`POST /api/app-auth/authorization`, a cookie session and nothing else,
   `app_authorization_browser_only`). The password is typed on that page,
   never in the app.

3. **A sign-in is a device, and a device is the token family.**
   `app_device` holds one row per sign-in; codes, access tokens and refresh
   tokens hang on it, stored as hashes only (`hashAppSecret`). Access tokens
   are opaque (`exoa_`), live 15 minutes and are looked up on every request
   with their device and account, so a revocation is refused on the very next
   request. Refresh tokens (`exor_`) live 30 days and work once: each use
   issues a new pair. A refresh token used a second time, two refreshes
   racing with one token, and a code exchanged a second time all revoke the
   whole device. A code is spent by its first exchange attempt, right or
   wrong.

4. **The token is held to the app's purpose by the existing guard.**
   `SessionGuard` accepts `exoa_` as the credential `app_token`;
   `TokenScopeGuard` asks `appTokenMayRequest`, which takes the request class
   from `requestClassFor` like every other token (ADR-120): the admin class
   never, a read outside a short list of credential and account routes, and
   of the writes only starting, renaming and archiving a conversation, a file
   for it, a message, and stopping a run. A write nobody listed is refused.
   No route mints a further credential for an app token (the download
   route's `?direct=1` refuses it), the signed-in apps themselves are of the
   admin class, and an approval stays the person's at the browser, refused
   to every bearer as before.

   A message is the one write that starts more work: a run of the built-in
   AI as the person, which in the default `direct` mode could change pages.
   So a message sent with an app token creates its run with `writeMode`
   `PROPOSE`, and the worker takes that column as a ceiling beside the
   setting, the work item and the profile. The app cannot change a page by
   itself or through the assistant; what the assistant would change is a
   proposal the person applies at the browser (ADR-070).

5. **Revocation is immediate and announced.** The person signs a device out
   in the settings (`/api/me/app-devices`, admin class, so no app sees or
   ends the others); the app signs itself out at `/api/app-auth/revoke`
   (RFC 7009); locking or switching off the account revokes every device.
   Each revocation is published on the revocation channel (ADR-029) with the
   new reason `app_device_revoked` and a `credentialId` (`app:<deviceId>`); a
   process ends only connections opened with that credential, never the
   person's browser tabs, and the collaboration server, which never sees an
   app credential, ignores it.

6. **Realtime is a stream per run (#435, ADR-139).** The app token is
   accepted wherever the REST guard runs. The browser's socket keeps taking a
   cookie only; a token client follows a run on
   `GET /api/ai/runs/:runId/events`, a route behind the same guard, listening
   to the same revocation channel.

## Consequences

- An app can be signed in without anybody handling a token, and a lost phone
  is ended from the settings with one click.
- A private-use scheme can be claimed by another app on the same phone. PKCE
  makes a caught code worthless to anybody who did not start the flow; a flow
  started by a hostile app is what the consent click and the device name are
  for. A verified App Link would close that, and is a client added to the
  list, not a new design.
- A flaky network that loses a refresh answer costs a new sign-in, by design:
  the server cannot tell a lost answer from a stolen token.
- Spent refresh tokens are kept until their own expiry, so a replay is
  recognised; a device's expired tokens are swept when it refreshes.
- Widening what an app may do is an edit to `APP_TOKEN_WRITES`, with a test,
  and never a side effect of a new route.
