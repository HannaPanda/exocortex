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

| Field         | Value                                                                                                                                                                                   |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `client_id`   | `exocortex-android`                                                                                                                                                                     |
| client secret | none: a public client, PKCE with `S256` is required                                                                                                                                     |
| redirect URIs | `io.github.hannapanda.exocortex:/oauth2redirect` (release), `io.github.hannapanda.exocortex.debug:/oauth2redirect` (debug); a verified App Link is not set up yet, see "App Link" below |
| scope         | `app` (the only one; leaving `scope` out means `app`)                                                                                                                                   |
| registration  | in code, `APP_OAUTH_CLIENTS` in `packages/auth/src/app-oauth.ts`; no dynamic registration                                                                                               |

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

**A refresh token works once, with one grace answer.** Presented a second
time, it is taken for a copy in somebody else's hands, and the whole device is
revoked: every access and refresh token of that sign-in, including the
newest. There is one exception (issue #437): within **30 seconds** of its use
(`APP_REFRESH_REUSE_GRACE_SECONDS`), the same refresh token presented once
more gets a second, different pair instead. That covers the app's own two
cases: two requests that notice the expired access token together and both
refresh, and a refresh whose answer was lost and is sent again.

The two pairs stay one chain. Whichever of the two refresh tokens the app uses
first retires the other, together with its access token: that access token is
answered `401 api_token_invalid` from then on, and its refresh token presented
later revokes the device. A third presentation inside the window, a
presentation after the window, and one after the newer token was already used
all revoke the device as before. A code exchanged a second time revokes the
device too, also when both exchanges arrive at the same moment.

So the app still keeps exactly one refresh in flight (the grace answer is a
safety net, not a way of working), stores the pair of the answer it goes on
with whole, refresh token first, and only then uses the new access token.
After `invalid_grant` on a refresh, the only way on is a new sign-in.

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
  ticket), and every share route, reads included: a page's `shares` and
  `inherited-shares`, `/api/shares/:id`, a workspace's `shares`,
  `/api/me/shares`, `/api/me/outgoing-shares` and a public link's
  `/api/share/…`. A share list can carry a public link's address. Each is
  named whole (issue #437), so an id that contains the word "share" is no
  share route.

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
A device whose refresh tokens have all run out is ended the same way by the
nightly `prune-app-sign-ins` (reason `expired`), so it leaves the list even
if the app never comes back.
The next request with any of them is refused. The revocation is also
published on the revocation channel (ADR-029) with
`credentialId: "app:<deviceId>"` and the reason `app_device_revoked`; a
process holding a connection opened with that credential ends it, and the
person's browser tabs are untouched.

Only hashes are stored: `hashAppSecret` in `packages/auth/src/app-oauth.ts`,
SHA-256 over a domain-separated value that includes the prefix.

**Clean-up** (issue #437): `prune-app-sign-ins` runs daily at 04:42. Besides
ending devices that can no longer refresh, it deletes expired access and
refresh tokens, codes one day after they expired (until then a second
exchange still ends the device it made), and revoked devices 90 days after
their revocation. It works in batches and logs counts only.

## App Link (not set up yet)

Today the browser returns to the app through a private-use URI scheme. Any app
on the same phone can claim that scheme; PKCE makes a caught code worthless,
and the consent click names the device, but a verified Android App Link binds
the return to the real app. It is not set up, because one thing is missing:

**Missing: the SHA-256 fingerprint of the release signing certificate.** The
app repository (`HannaPanda/exocortex-android`) has no release yet. Its
release workflow writes `signing-certificate.txt` onto every release page
(`apksigner verify --print-certs`, line "certificate SHA-256 digest");
`docs/release.md` there describes creating the release key once. No
fingerprint may be guessed or taken from a debug build: the debug key differs
per machine.

Once the fingerprint exists, the set-up is:

1. **The fingerprint into the code**, beside the client in
   `APP_OAUTH_CLIENTS` (`packages/auth/src/app-oauth.ts`), as colon-separated
   upper-case hex (`AB:CD:…`, 32 bytes). It is public, not a secret.
2. **`/.well-known/assetlinks.json`** on the deployment's host, answered with
   `200`, `Content-Type: application/json`, over HTTPS, without a redirect:

   ```json
   [
     {
       "relation": ["delegate_permission/common.handle_all_urls"],
       "target": {
         "namespace": "android_app",
         "package_name": "io.github.hannapanda.exocortex",
         "sha256_cert_fingerprints": ["AB:CD:…"]
       }
     }
   ]
   ```

   Built from `APP_OAUTH_CLIENTS` by the API and reached through an nginx
   location like the OAuth discovery documents (`deploy/nginx/`), so the file
   and the client list cannot disagree.

3. **A second redirect URI** for the release client, `https://<deployment>`
   plus a fixed path (for example `/app-verbinden/zurueck`), derived from
   `APP_URL` rather than written into the list, because every deployment has
   its own host. It is compared whole like the others. The web answers that
   path with a short page ("Zurück zur App"), for a phone where the link was
   not verified; the page reads nothing from the query, and the code in it is
   worthless without the app's verifier.
4. **In the app:** an intent filter with `android:autoVerify="true"` for
   `https`, the host and that path on the activity that takes the redirect,
   and the HTTPS redirect in the authorization request when the link is
   verified (`adb shell pm get-app-links io.github.hannapanda.exocortex`).
5. **The custom scheme stays** for the debug build
   (`io.github.hannapanda.exocortex.debug:/oauth2redirect`) and for a
   deployment whose host the app does not list. The release scheme can be
   removed once every release in use takes the App Link.

## Realtime: a run's event stream

The app token is accepted wherever the REST API's guard runs. The browser's
socket (`/realtime`) still takes a session cookie only. A token client follows
one run at a time on a server-sent event stream (issue #435, ADR-139):

```
GET /api/ai/runs/<runId>/events
Authorization: Bearer exoa_…
Accept: text/event-stream
Last-Event-ID: <last id the app received>     (only when reconnecting)
```

The `runId` is the one `POST /api/ai/conversations/:id/messages` answers with.
Open the stream right after that answer; deltas written before the stream
connected are delivered first.

**Messages.** Every message has `event:` and one line of JSON in `data:`. The
JSON is the same envelope the browser's socket carries:
`{ "type", "workspaceId", "correlationId", "emittedAt", "payload" }`.

| `event`                | `payload`                                                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `ai.run.progress`      | `runId`, `status`, `delta` (append it), `sequence`, `recipientUserId`; the message's `id:` is the `sequence`               |
| `ai.run.phase`         | `runId`, `phase` (`generating`, `reasoning`, `compacting`, `retrying`): what the run is busy with while no text arrives    |
| `ai.run.tool_call`     | `runId`, `iteration`, `toolName`, `status`, `target`, `subject`: a tool call; the next delta starts a new turn             |
| `ai.run.reasoning`     | `runId`, `turn`, `delta`, `sequence`: what the model thinks, only for the person who asked                                 |
| `ai.run.completed`     | `runId`, `status`, `text` (the final answer, whole), `usage`; the last message                                             |
| `ai.run.failed`        | `runId`, `status` (`failed`, `cancelled`, `timed_out`), `errorCode`, `detail`, `detailKey`, `detailArgs`; the last message |
| `ai.run.gap`           | `runId`, `afterSequence`, `nextSequence`: deltas in between are missing, see below                                         |
| `ai.run.stream_closed` | `runId`, `reason`: the stream ends while the run goes on, see below                                                        |

Lines starting with `:` are heartbeats (every 25 seconds) and carry nothing.
After `ai.run.completed` or `ai.run.failed` the server ends the response; the
app closes the stream and does not reconnect. A run that already ended answers
with that one message and ends.

**Reconnecting.** After a dropped connection, open the stream again with
`Last-Event-ID` set to the `id` of the last `ai.run.progress` received (the
server also sends `retry: 3000`). The stream goes on after that sequence:
every delta exactly once, in order. The API keeps the deltas of a run in
memory while it writes, so a short drop loses nothing. When it no longer has
them (the API restarted, or the app was away long), `ai.run.gap` comes right
before the next delta: the text from `afterSequence + 1` to
`nextSequence - 1` is missing. Then take the answer so far from
`GET /api/ai/runs/<runId>` (`resultText`, the turn being written, as of the
worker's last heartbeat) and append the deltas that follow. `ai.run.completed`
carries the final answer whole either way. `ai.run.phase`, `ai.run.tool_call`
and `ai.run.reasoning` are live only and not delivered again; after the run,
`GET /api/ai/conversations/:id` has every turn as it was stored.

**`ai.run.stream_closed` reasons.**

| `reason`             | What the app does                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| `reconnect`          | connect again with `Last-Event-ID` (restart, the stream's hour is up, the app read too slowly) |
| `credential_expired` | refresh the access token, then connect again                                                   |
| `credential_revoked` | the device was signed out: delete the tokens, sign in again                                    |
| `access_revoked`     | the account no longer reaches this run; stop                                                   |

The access token lives 15 minutes, and a stream ends with it
(`credential_expired`). A refresh shortly before it expires and a reconnect
with `Last-Event-ID` lose nothing.

**Refusals,** in the API's envelope, before any message: `401` without a valid
token (as everywhere), `404 not_found` for a run that does not exist, that the
account cannot read, or that belongs to another person's chat, `429
rate_limited` beyond ten open streams per account, `403 forbidden` for a
service token.

**Revocation** ends a stream at once: signing the device out publishes
`app_device_revoked` with its `credentialId`, and every stream opened with it
ends with `credential_revoked`. The same holds for an `exo_` token and for a
browser session that opened a stream. Every 30 seconds each stream also asks
again whether its credential holds and whether the account still reaches the
run.

## Tests

- `packages/auth/src/app-oauth.test.ts`: PKCE, the redirect comparison, the
  request checks, the token policy.
- `apps/api/src/app-auth/app-auth.integration.test.ts`: sign-in, a wrong
  verifier, a wrong redirect, refresh, rotation, reuse, revocation with the
  published notice, the refused routes, and the MCP connectors' flow left as
  it was. Since issue #437 also, sent truly in parallel: two refreshes of one
  token (two pairs, one chain), three (the device ends), and codes exchanged
  twice at once (the device ends); reuse after the window; and every route
  of the running application whose path names shares, listed and refused,
  while an id containing the word changes no route's answer.
- `apps/worker/src/processors/maintenance-tasks/app-sign-ins.integration.test.ts`:
  the clean-up ends a device that can no longer refresh, deletes what expired
  and old revoked devices, keeps what a live device needs, and logs counts
  only.
- `apps/api/src/realtime/realtime.gateway.test.ts`: a credential's revocation
  ends only connections opened with it.
- `apps/api/src/ai/run-stream/run-event-streams.integration.test.ts`: the
  run's stream on a real socket: what an app receives, a finished run, an
  unannounced end, resuming after `Last-Event-ID`, a gap, refusals, a
  withdrawn membership, and revoking an app, an `exo_` token and a session.
- `apps/api/src/ai/run-stream/run-delta-log.test.ts` and
  `run-stream-frames.test.ts`: the delta log's limits, the message format,
  the privacy filter and the end built from a run's row.
