# Sign-in for the native apps

How a native app (today the Android app, `HannaPanda/exocortex-android`) signs
in to an eXocortex deployment, what its tokens may reach, and how a person
signs it out again. The decision and its reasons are ADR-138; this document is
what an app needs to implement it and what a change on this side has to keep.

It is OAuth 2.0 for native apps (RFC 8252): the authorization code flow with
PKCE, a public client without a secret, and the person's browser in between.
The person types their password on the deployment's own page in the system
browser (a Custom Tab), never in the app.

This is a server of its own, beside the OAuth server for remote MCP clients
(ADR-018, `docs/mcp.md`). The two share no client, no token and no endpoint:
an app token is refused at `/api/mcp`, and an MCP token is refused by the REST
API and by the app's token endpoint.

## The client

| Field         | Value                                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `client_id`   | `exocortex-android`                                                                                                        |
| client secret | none: a public client, PKCE with `S256` is required                                                                        |
| redirect URIs | `io.github.hannapanda.exocortex:/oauth2redirect` (release), `io.github.hannapanda.exocortex.debug:/oauth2redirect` (debug) |
| scope         | `app` (the only one; leaving `scope` out means `app`)                                                                      |
| registration  | in code, `APP_OAUTH_CLIENTS` in `packages/auth/src/app-oauth.ts`; no dynamic registration                                  |

A redirect URI is compared whole: no prefix, no added path, no query. A new
client or a new redirect is a change to that list, reviewed like any other.

## The flow

1. The app makes a code verifier (43 to 128 characters of the unreserved set)
   and its `S256` challenge, and a random `state`.
2. It opens the authorization page in a Custom Tab:

   ```
   https://<deployment>/app-verbinden
     ?client_id=exocortex-android
     &redirect_uri=io.github.hannapanda.exocortex:/oauth2redirect
     &response_type=code
     &code_challenge=<challenge>
     &code_challenge_method=S256
     &state=<state>
     &scope=app
     &device_name=<what the person will see in their settings, at most 80 characters>
   ```

3. A signed-out person signs in on `/anmelden` and comes back to the page. The
   page names the app and the device and says what the app may do. "Erlauben"
   sends the browser to the redirect with `code` and `state`; "Abbrechen" sends
   it there with `error=access_denied` and `state`. A request with an unknown
   client or a redirect that is not registered is answered on the page and
   never redirected.
4. The app checks `state` and exchanges the code within two minutes:

   ```
   POST /api/app-auth/token
   Content-Type: application/x-www-form-urlencoded

   grant_type=authorization_code&code=<code>&redirect_uri=<same redirect>
     &client_id=exocortex-android&code_verifier=<verifier>
   ```

   JSON with the same fields is accepted too. The answer (RFC 6749 §5.1,
   `Cache-Control: no-store`):

   ```json
   {
     "access_token": "exoa_…",
     "token_type": "Bearer",
     "expires_in": 900,
     "refresh_token": "exor_…",
     "scope": "app"
   }
   ```

5. Every API request carries `Authorization: Bearer <access token>`.
6. Shortly before or after the access token expires, the app refreshes:

   ```
   POST /api/app-auth/token
   grant_type=refresh_token&refresh_token=<refresh token>&client_id=exocortex-android
   ```

   The answer has the same shape, with a **new** refresh token. The old one
   is spent.

7. Signing out in the app:

   ```
   POST /api/app-auth/revoke
   token=<refresh or access token>&client_id=exocortex-android
   ```

   Always `200 {}` for a known client (RFC 7009), whether or not the token was
   known. Either token ends the whole device. The app deletes its tokens
   whatever the answer.

## Lifetimes and rotation

| What               | Lifetime                                               |
| ------------------ | ------------------------------------------------------ |
| authorization code | 2 minutes, one exchange attempt                        |
| access token       | 15 minutes                                             |
| refresh token      | 30 days from its issue; every refresh issues a new one |

A device that is used at least once a month stays signed in. One that is not
has to sign in again.

**A refresh token works once.** Presented a second time, it is taken for a
copy in somebody else's hands, and the whole device is revoked: every access
and refresh token of that sign-in, including the newest. The same happens when
two refreshes with the same token race each other, and when a code is
exchanged a second time. So the app keeps exactly one refresh in flight and
stores the new refresh token before it uses the new access token. After
`invalid_grant` on a refresh, the only way on is a new sign-in.

## Errors

The token and revocation endpoints answer in OAuth's own shape (RFC 6749
§5.2) with status 400: `{"error": "...", "error_description": "..."}`, where
`error` is `invalid_request`, `invalid_client`, `invalid_grant`,
`unsupported_grant_type` or `invalid_scope`. Both endpoints are rate-limited
per address (30 a minute).

Every other route answers in the API's envelope (`code`, `message`,
`correlationId`). For an app token:

| Status and code                    | Meaning                                              |
| ---------------------------------- | ---------------------------------------------------- |
| `401 api_token_expired`            | the access token ran out: refresh                    |
| `401 api_token_invalid`            | unknown or revoked: delete the tokens, sign in again |
| `403 user_disabled`                | the account is switched off                          |
| `403 api_token_insufficient_scope` | an app may not make this request                     |

## What an app token may reach

Decided in `TokenScopeGuard` by `appTokenMayRequest` (`packages/auth/src/api-token.ts`),
from the same request class every other token is judged by
(`requestClassFor`, ADR-120):

- **reads**: every `GET`, and every `POST` that declares itself a read
  (`@ReadsOnly()`), outside the list below;
- **writes**, and only these: `POST /api/ai/conversations`,
  `PATCH` and `DELETE /api/ai/conversations/:id` (rename, archive),
  `POST /api/ai/conversations/:id/attachments`,
  `POST /api/ai/conversations/:id/messages`, `POST /api/ai/runs/:id/cancel`;
- **never**: the admin class (the admin API, API tokens, connections, the
  signed-in apps themselves, standing decisions), the account's credentials
  and keys (`/api/me/ai-connections`, `/api/me/calendars`,
  `/api/me/channels`, a workspace's `credentials`), account deletion, data
  export, the transcription consent, push devices and messages to oneself,
  every route that mints a further credential (upload and download tickets,
  a signed storage address, `?direct=1` on a file download, a collaboration
  ticket), and every share route, reads included (`/shares`,
  `/outgoing-shares`, `/inherited-shares`): a share list can carry a public
  link's address.

**A message from the app starts a run that only proposes.** The app may not
change pages, so the run of the built-in AI its message starts may not
either: `POST /api/ai/conversations/:id/messages` with an app token writes
`writeMode: PROPOSE` onto the new run, and the worker takes that as the run's
ceiling beside `ai.writeMode`, the work item and the profile
(`resolveRunWriteMode`). What the assistant would change on a page becomes a
proposal the person applies in the browser (ADR-070). Research on the web and
every other write of the run are held to the proposing mode the same way.

Each allowed route still asks its service as usual: a conversation, a run or
a file of another person is not found. An approval stays a person's at the
browser (ADR-068, ADR-070, ADR-137); an app token is a bearer and is refused
there like every other. A new write route is refused to apps until somebody
adds it to the list on purpose.

## Devices and revocation

Every sign-in is a row in `app_device`: the account, the client, the device
name the app sent, when it signed in and when it was last used (to the
minute). The person sees them in the settings under "Verbindungen", "Angemeldete
Apps", and signs each out on its own (`GET` and `DELETE /api/me/app-devices`,
browser or an `admin` token; never an app).

A revocation, from the settings, from the app's sign-out, from a replayed
token, from an expired refresh token, or because the account was locked or
switched off, marks the device and deletes all its tokens in one transaction.
The next request with any of them is refused. The revocation is also
published on the revocation channel (ADR-029) with
`credentialId: "app:<deviceId>"` and the reason `app_device_revoked`; a
process holding a connection opened with that credential ends it, and the
person's browser tabs are untouched.

Only hashes are stored: `hashAppSecret` in `packages/auth/src/app-oauth.ts`,
SHA-256 over a domain-separated value that includes the prefix.

## Realtime

The app token is accepted wherever the REST API's guard runs. The browser's
socket (`/realtime`) still takes a session cookie only; the event stream for
token clients follows with issue #435, behind the same guard and the same
revocation channel. Until then the app reads `GET /api/ai/runs/:id`.

## Tests

- `packages/auth/src/app-oauth.test.ts`: PKCE, the redirect comparison, the
  request checks, the token policy.
- `apps/api/src/app-auth/app-auth.integration.test.ts`: sign-in, a wrong
  verifier, a wrong redirect, refresh, rotation, reuse, revocation with the
  published notice, the refused routes, and the MCP connectors' flow left as
  it was.
- `apps/api/src/realtime/realtime.gateway.test.ts`: a credential's revocation
  ends only connections opened with it.
