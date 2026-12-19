-- The deployment's connections are released for every purpose, in the order
-- `INFERENCE_PURPOSES` lists them (issue #406, ADR-129). The voice messages
-- migration (ADR-136) added `transcription` to the OpenRouter row alone and
-- sorted its list on the way; this writes both rows back to the full list in
-- its own order, the Cline row included, which no voice message reaches
-- because speech to text is an OpenRouter call. Written by hand, like every
-- migration here.

UPDATE "ai_provider_connection"
SET "purposes" = ARRAY[
  'chat', 'image', 'title', 'icon', 'search_answer', 'compaction', 'fill',
  'automation', 'checkpoint', 'memory', 'overview', 'decision', 'embedding',
  'extraction', 'transcription'
]::TEXT[]
WHERE "scope" = 'SYSTEM';
