# ADR-143: An answer is read out on a key its person may use, and the sound is not kept

Status: accepted (2026-12-22, issue #436)

## Context

An answer of the built-in AI should be heard as well as read: in the chat, in
the Android app, and on Telegram. Whoever wants it brings their own ElevenLabs
key, or the server's administrator stores one that serves every account. A
key in the environment, as ADR-129 has it for the deployment's other
connections, would need a shell on the server.

ElevenLabs keeps text and audio in the history of the account that paid.
Whoever manages that account can read there what was read out.

## Decision

1. **ElevenLabs is a connection, `speech` is a purpose.** The provider
   `elevenlabs` is released for `speech` only, and `speech` is served by it
   only (check constraint). The policy is `USER` → `SYSTEM`: a person's own
   key pays first, the server's when they have none. A workspace holds no
   key for this. A present but disabled or ambiguous own connection refuses,
   as everywhere (ADR-129).
2. **The server key is a stored secret.** This changes ADR-129 for one
   provider: a `SYSTEM` row of `elevenlabs` holds an encrypted secret bound to
   scope and provider instead of naming a variable. An admin sets it
   (`/api/admin/speech-key`, page "KI-Modelle"); it is never answered, only
   its last characters.
3. **Off until the deployment and the person said yes.** `ai.speechAllowed`
   defaults to off. The person's consent names provider, model and the paying
   account (`USER` or `SYSTEM`) and covers a call only while all three match,
   because the account decides who can read the history. It is given and
   withdrawn in the browser only. Both provider lists of ADR-129 hold.
   `loadSpeechGate` is asked before every piece.
4. **The API streams, no queue in between.** `POST /api/ai/speech` answers
   `audio/mpeg` while the provider still speaks. It takes a finished run the
   caller may read (ADR-108) with a part number, or a text. Long answers are
   cut into parts, the first one short, and the client asks for the next part
   only while somebody listens.
5. **The model hears words, not markup.** `speakableText` drops code blocks,
   link addresses and formatting.
6. **On Telegram the text always comes first.** The voice message follows as a
   part of its own, when the person spoke themselves (default), always or
   never, and reads about the first 5000 characters. A failure costs the
   voice message, never the answer, and it is not tried twice.
7. **Nothing is kept.** No object, no cache, no log line with words. Each call
   is an `ai_run` of kind `SPEECH` with the characters and the payer.
8. **A run never speaks.** Every changing route refuses a run's service token
   (`speech_from_run`). The app token may call `POST /api/ai/speech`, not the
   consent and not the settings.

## Consequences

- Two people on the server key share one character budget and one history. The
  consent says so before the first call.
- Changing `ai.speechModel` asks everybody again, and so does an own key added
  after consenting to the server's.
- A voice belongs to an account. When the paying account lacks the chosen one,
  the default voice reads instead.
- Stopping in the middle of a part still pays for that part.
- Another engine means a new `SpeechEngine` and a new provider, not a new
  route.
