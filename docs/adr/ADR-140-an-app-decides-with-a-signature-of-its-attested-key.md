# ADR-140: An app decides with a signature of its attested key, never with its token

Status: accepted
Date: 2026-12-21
Issue: #438 (deciding approvals, proposals and questions in the Android app)
Builds on ADR-013, ADR-033, ADR-068, ADR-070, ADR-086, ADR-103, ADR-119,
ADR-137, ADR-138. Johanna's decision on key attestation of 2026-12-20,
recorded in #438.

## Context

Since ADR-138 the Android app signs in as a device with a narrow token, and a
run its chat starts only proposes. An approval, a proposal and a run's
question then wait for the person at the browser. Johanna asked to decide
them in the app: "ich will nicht zwischen App und Browser wechseln müssen".

An approval is the point where a person stops an agent (ADR-068 addendum of
issue #425). The app token is a bearer that lives for months on a phone. If
it alone could pass an approval, whoever holds a copy could, and the line of
#425 (an approval takes the person's own presence) would be gone. The
messenger button (ADR-137) passes it with a one-time value in the person's
own private chat; an app needs its own proof that the person at the device
agreed just now.

## Decision

1. **A key per device, in the phone's hardware, signing only after an
   unlock.** The app generates an EC P-256 key in the Android Keystore that
   signs only after fingerprint or device credential, for every use (no
   timeout), and hands in the public half. The private half never leaves the
   phone. One key per device (`app_device_key`); a new one replaces it only
   after the person switched approvals on again in the browser.

2. **The key is attested when it is handed in, and the attestation is
   checked here, not trusted.** The app sends the Keystore's certificate
   chain. `verifyKeyAttestation` (`packages/auth`, Node's crypto and a small
   DER reader of our own, no dependency) requires: each certificate signed by
   the next; a chain ending at one of Google's roots, vendored with source and
   date (the RSA root and the new ECDSA root during Google's move, compared by
   key); the security level TEE or StrongBox for both the attestation and
   KeyMint; an EC P-256 signing key generated inside; per-use user
   authentication (a user authentication type, no timeout, "no
   authentication required" nowhere); exactly the package
   `io.github.hannapanda.exocortex` signed with a configured certificate;
   the one-time challenge this server issued; and no certificate of the chain
   on Google's revocation list. Bootloader and verified-boot state are stored,
   never required, so a device with its own system keeps working. Validity is
   checked for chains under the newer roots; under the old RSA root Google
   asks verifiers to ignore it, because factory keys of older phones carry
   expired certificates, and the revocation list covers those.

3. **The trust anchors are not runtime settings.** The roots are a file in
   the repository, never fetched. The release app's signing certificate is
   `APP_RELEASE_SIGNING_CERT_SHA256` in the environment, not in the `setting`
   table: an admin token writes settings, and whoever sets this value decides
   which software may hold the keys (ADR-013 keeps credentials and anchors of
   that kind out of the table, as ADR-048 does with the VAPID pair). There is
   no release yet, so it is unset, and switching approvals on for the release
   app is refused with `app_attestation_fingerprint_missing`; no fingerprint
   is assumed. The revocation list is the one network call: the guarded
   fetch (ADR-033, ADR-086), kept in memory, refreshed after an hour, and
   refused past a day without a fresh copy
   (`app_attestation_revocation_list_unavailable`). It is asked when
   approvals are switched on and when a key is handed in, never for a
   decision.

4. **The switch is the browser's, per device, off by default.**
   `PUT /api/me/app-devices/:id/approvals` refuses every token, the app's own
   included, with `app_approvals_browser_only` (the reasoning of ADR-136 and
   ADR-137), and asks for the password to switch on. Switching on opens a
   ten-minute window: in it the app fetches a one-time enrolment challenge
   (only its hash is stored) and hands in the chain generated with it. The
   challenge is spent by the first attempt, right or wrong. Switching off
   deletes the key and every open challenge.

5. **One challenge per decision, bound to everything the person saw.** The
   app asks `POST /api/app-device/decision-challenges` with what it wants to
   decide. The API binds a canonical text to the person, the device, the
   item, the option or apply and reject, the chosen changes, a proposal's
   content hash, every page the decision touches at its revision now
   (`DocumentContent.yjsUpdatedAt`, ADR-068), a nonce and two minutes. Only
   the text's hash is stored; the row holds what will be decided, the text is
   what the signature covers. The person confirms in the app, the Keystore
   signs the text's bytes (ECDSA P-256 with SHA-256) after the unlock.

6. **Redeeming claims first, then asks everything again.**
   `POST /api/app-device/decisions` deletes the challenge's row by its hash
   before anything else, so a challenge decides once. Then: the device the
   token names is the device of the challenge, the expiry, the device not
   revoked, the switch on, a key there, the signature valid, every bound page
   still at its revision and the proposal still hashing the same. Then the
   decision goes through the browser's own service calls as the person, with
   the new answer path `app_signature`: `AttentionService.resolve` for an
   approval or a question, `ChangesetsService.apply` and `reject` for a
   proposal. Their checks hold unchanged (membership, recipient, options, the
   approval's binding to its pages, ADR-119's refusal to answer a proposal's
   approval without deciding it, each change's own revision, the right to
   write each page), and so does the carry-on of a paused run.

7. **The app token alone decides nothing, and nothing else changes.** The
   resolve, apply and reject routes still refuse the app token
   (`api_token_insufficient_scope`), an `exo_` token and an agent session
   (`attention_human_only`, `changeset_human_only`), and a run's token
   (`run_person_only`). The app's four writes are in `APP_TOKEN_WRITES`;
   each answers the app's own device only (`app_device_only`), and the
   worker's token is refused them as a person's routes. The browser and the
   Telegram button are untouched.

8. **Revocation ends the key.** Signing the device out deletes its key and
   challenges with its tokens (`revokeAppDevices`); the same phone signed in
   again is a new device without a key.

9. **A development switch for the debug build only.**
   `apps.debugAttestationAllowed` (deployment, off) lets the debug build
   (`io.github.hannapanda.exocortex.debug`) hand in a key without a hardware
   attestation, from any root, as an emulator gives it; never the release
   build. It is in `SETTING_BROWSER_ONLY`: the settings route refuses it to
   every token, an admin's included (`setting_browser_only`). Switching it
   off deletes every key a debug build handed in, and a debug key that was
   being stored in that moment is refused and deleted at its next use.

## Consequences

- A person decides in the app with one fingerprint per decision. A copied
  token, a copied challenge or a replayed request decides nothing.
- Until the app has a release and its certificate's fingerprint is set,
  only the debug build under the development switch can be switched on. The
  success path is proven with synthetic chains from a root a test makes,
  which reaches the verifier only through the provider
  `APP_ATTESTATION_ROOTS` the test overrides.
- A decision costs two requests and a prompt. A challenge left unsigned is
  swept by `prune-app-sign-ins`.
- A page someone edits while the person decides refuses the decision
  (`app_decision_revision_changed`); the app reloads and asks again.
- Google changing its roots is a commit here, with the new file's
  fingerprints checked by a test.
- The browser's settings show per device the switch, whether a key is there
  and how it is held, and when the app last decided.
