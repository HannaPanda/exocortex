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
   whole device (the racing refresh since issue #437 with one grace answer,
   see the addendum). A code is spent by its first exchange attempt, right or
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
- A flaky network that loses a refresh answer costs a new sign-in when the
  retry comes later than the grace window of the addendum below; inside it,
  the retry gets a second pair.
- Spent refresh tokens are kept until their own expiry, so a replay is
  recognised; a device's expired tokens are swept when it refreshes, and the
  rest by `prune-app-sign-ins` (addendum).
- Widening what an app may do is an edit to `APP_TOKEN_WRITES`, with a test,
  and never a side effect of a new route.

## Addendum (issue #437): hardening after the first review

Five points from the review of #434. None blocked the app; the first met a
real app in everyday use.

1. **A grace answer for concurrent refreshes.** An app that refreshes twice
   at the same moment (two calls notice the expired access token together),
   or sends a refresh again after its answer was lost, used to revoke its own
   device. The tokens are stored as hashes only, so "the same pair again" is
   not possible without storing it, and storing secrets is what the design
   rules out. Instead: within `APP_REFRESH_REUSE_GRACE_SECONDS` (30) of its
   use, a refresh token presented once more gets a second, different pair,
   once (`graceIssuedAt`), and only while the chain has not moved on (no
   token issued from it has been used). The two pairs are siblings
   (`parentId`); the first refresh token used of them retires the other with
   its access token (`supersededAt`, `refreshTokenId` on the access token),
   so the device stays one chain. A retired token presented later, a third
   presentation in the window, and any reuse outside it revoke the device as
   before.

   Why this and not a longer window or no rotation: the window is also what
   a copy of a just-used token gets, one sibling pair, and the sibling rule
   keeps detection. Whichever side uses its refresh token second finds it
   retired and revokes the device, so a copy is found out at the latest one
   access token's lifetime (15 minutes) after it was used, and never forks
   the device into two living chains. Thirty seconds covers both of the
   app's cases (milliseconds for a race, a read timeout plus a retry for a
   lost answer) and nothing beyond them. The app is still told to keep one
   refresh in flight; the grace answer is a net, not a protocol.

2. **The share routes are named whole.** The refusal for app tokens matched
   a word anywhere in the path, so an id containing it was refused too. The
   list now names each share route with anchored patterns, like the other
   entries. A new share route is not caught by a pattern any more; the
   integration test lists every route of the running application whose path
   names shares and fails for one that is not refused, so adding one is a
   decision in the same change.

3. **A code exchanged twice at the same moment is caught.** The second
   exchange used to read the code before the first had attached its device,
   so it found nothing to end. Each exchange now holds the code's row
   (`SELECT … FOR UPDATE`) for its whole transaction, and each refresh holds
   its device's row; requests that arrive together are decided one after
   the other in the database, never by a check before the write.

4. **Clean-up is a maintenance task.** `prune-app-sign-ins`, daily: it ends a
   live device whose refresh tokens have all run out (reason `expired`,
   without a notice, since none of its access tokens can still be valid),
   deletes expired access and refresh tokens, codes a day after they expired
   (until then a replayed code still ends its device), and revoked devices 90
   days after their revocation. Batches of 500, counts only in the log.

5. **The App Link is prepared, not built.** A verified Android App Link needs
   the SHA-256 fingerprint of the release signing certificate, and the app
   repository has no release yet, so there is none. Nothing was built halfway
   and no fingerprint was assumed: `docs/app-sign-in.md` ("App Link") names
   what is missing and the steps once it exists: the fingerprint beside the
   client in `APP_OAUTH_CLIENTS`, `/.well-known/assetlinks.json` built from
   that list, a second redirect `https://<deployment>/…` derived from
   `APP_URL` and compared whole, the app's verified intent filter, and the
   custom scheme kept for the debug build. Until then the consequence above
   about a claimed scheme holds unchanged.

## Addendum (issue #438): decisions in the app take a signature

Decision 4 said an approval stays the person's at the browser. Since
ADR-140 the person may also decide in the app, per device and only after
switching it on in the browser: each decision needs the signature of the
device's attested hardware key over a one-time challenge. The app token
alone still passes no approval and decides no proposal; `APP_TOKEN_WRITES`
gained the four routes of the app's own device, each answering only that
device, and a revocation deletes the device's key with its tokens.
