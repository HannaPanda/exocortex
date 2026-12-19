# ADR-136: A voice message is the person's text, and its sound is not kept

Status: accepted
Date: 2026-12-19
Issue: #211 (phase C, voice messages)
Builds on ADR-023, ADR-030, ADR-063, ADR-090, ADR-095, ADR-110, ADR-129,
ADR-134. Johanna's decisions of 2026-12-19.

## Context

Phase C of #211 asked for voice messages on Telegram, and Johanna decided to
build them for the browser's chat at the same time: a microphone in the
composer and an audio file attached there. A voice is personal data of a
different kind than a typed sentence. It leaves the host for a provider, it
can identify a person by itself, and a deployment that started sending it
somewhere on an update would be doing something nobody agreed to. Three
questions had to be answered before any code: who pays, who agrees, and what
is kept.

## Decision

**Off by default, on in two steps.** `ai.transcriptionAllowed` is the
deployment's switch (default `false`); off means off everywhere, a person's
own provider connection included. `ai.transcriptionEnabled` is a workspace's
(default `false`, set by its owner or an admin): it lets the workspace's and
the deployment's connection pay for its members' voice messages. Under
ADR-023 a ceiling on one key is also its inherited default, so a ceiling on
`ai.transcriptionEnabled` would either keep every workspace off or switch all
of them on at once; the deployment's switch is therefore a key of its own and
is read beside the workspace's.

**A purpose of its own.** `transcription` is a purpose of the connection
resolver (ADR-129) with the policy `USER` → `WORKSPACE` → `SYSTEM`, narrowed
by `transcriptionInferencePolicy`: the person's own connection always comes
first, because they asked and they consented; the workspace's and the
deployment's only where the workspace switched voice messages on. Otherwise a
person without a connection of their own gets `no_connection` and nothing is
sent. No `ai.subscriptionFallback`: no subscription preset serves speech to
text. Existing connections were released for the purpose by the migration,
the deployment's OpenRouter connection included; whether one is asked is
decided per call by the switches and the consent.

**Consent per person, bound to what it consented to.** A
`transcription_consent` row holds the provider, the model and whether the
routing in force promises no retention (`noRetention`), with the time it was
given. It covers a voice message only while all three are what the
deployment names now (`consentCovers`); a new model, another provider or a
routing that stops promising no retention asks again. It is given and
withdrawn only by the person signed in at the browser
(`transcription_consent_browser_only` for every token, an agent's and a
run's alike): in the settings, or in the dialog the first click on the
microphone opens. The request names the terms the person read, and terms that
changed in between are refused (`transcription_terms_changed`), never
covered. Telegram without a consent answers one sentence with a link to the
browser and never downloads the file.

**Where the audio goes is configuration.** The model is
`ai.transcriptionModel` (default `openai/whisper-large-v3-turbo`), called
through OpenRouter's speech-to-text route (`POST /audio/transcriptions`) with
the bytes as `input_audio` in the body, never an address. The routing is
`ai.providerRouting` with `ai.transcriptionProviderRouting` laid over it key
by key (ADR-063); the latter defaults to `{"data_collection": "deny", "zdr":
true}`, so the default reaches only providers that neither keep nor train on
the audio, and the consent text says so only while both hold. The engine is
an interface (`Transcriber` in `packages/ai/src/transcription.ts`) cut at
bytes and a format in, words and their cost out; a local Whisper service
would be a second implementation and a provider of its own in the resolver,
nothing else.

**The text is the person's, the sound is not kept.** In the browser the text
comes back to the composer and the person reads and corrects it before it is
sent; on Telegram it goes straight on as the message, and the bot repeats
what it heard. Either way it is the person's own message, without the
foreign-text fence (ADR-030): they said it. Forwarded voice messages stay
refused. The browser's audio is one object (`transcriptions/<user>/<id>`),
written only after every check holds, read once by the worker and deleted
after the call whatever it answered; the minute sweep (`reap-stale-ai-runs`)
deletes anything older than ten minutes that a request left behind, and the
backup skips the prefix. Telegram's audio is never stored at all. What stays
is the `transcription` row (source, format, size, length, outcome, the
`ai_run` that paid; never audio, never text) for 30 days. The row is kept
without its object rather than deleted with it because it is the
machine-readable status and diagnosis the browser, `exo_transcription_status`
and `exo_transcription_get` read.

**Paid like a run, bounded before it is sent.** Every call is an `ai_run` of
kind `TRANSCRIPTION` written when it is over (ADR-090, ADR-110), with the
connection, billing scope, routing reason, duration and the provider's
reported cost, so the usage report counts it. A voice message is at most
`TRANSCRIPTION_MAX_SECONDS` (600) and `TRANSCRIPTION_MAX_BYTES` (20 MiB); the
length is read from the container where it says (Ogg, WebM, MP4, WAV, FLAC,
MP3, ADTS; `packages/contracts/src/audio.ts`) and taken from the browser's or
Telegram's declaration otherwise, and Telegram's declared size and length
refuse a file before it is fetched.

**Parity.** Reading the state is a tool on both surfaces
(`exo_transcription_status`, `exo_transcription_get`). Sending audio is the
browser's and Telegram's (`POST /api/ai/transcriptions` refuses a run with
`transcription_from_run`); consenting is the person's at the browser; both
are `EXEMPT` with these reasons. Switching voice messages on is an admin's or
a workspace owner's setting, as every setting is.

## Consequences

- A deployment that updates sends no audio anywhere until an admin, a
  workspace and a person each said yes.
- Changing the model or loosening the routing silently stops voice messages
  for everybody until they consent again; that is the point, and the browser
  and the bot say why.
- A person with their own OpenRouter connection can use voice messages in a
  workspace that did not switch them on, at their own cost.
- The audio exists for seconds in the worker and at most minutes in the
  storage, so a restore, a backup or a data export never contains a voice.
