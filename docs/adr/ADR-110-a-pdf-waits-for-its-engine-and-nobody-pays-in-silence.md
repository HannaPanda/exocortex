# ADR-110: a PDF waits for its engine, and nobody pays in silence

- Status: accepted
- Date: 2026-12-09

## Context

Issue #384 named three silent weaknesses of reading a PDF's text. When Docling
failed, the hosted engine read the document instead: paid by the length of the
document as output tokens, its answer cut at 32 000 tokens without anybody
checking `finish_reason`, and its cost accounted nowhere. A prepared PDF with a
lot of hidden text could cost several euros per call. When the hosted engine was
off as well, a failing Docling was retried by BullMQ five times within fifteen
seconds and the file then stayed `PENDING` for ever, with the error in the log
and nowhere else.

The decision (Johanna) is that the whole text has to arrive, no paid path takes
over on its own, and the admins hear about an outage so they can react.

## Decision

**The paid fallback is off by default.** `ai.pdfExtractorFallbackEnabled`
defaults to `false`. The code stays for a deployment without Docling, which
can switch it on deliberately. Switched on, every hosted call is an `ai_run`
of kind `EXTRACTION`, written once when it is over through the recorder a
picture uses (ADR-090), on the uploader and the file's page; and an answer
whose `finish_reason` is anything but `stop` is stored with `textTruncated`
instead of passing for the whole document.

**A failing engine makes the file wait, not fail.** A run in which every
engine threw writes `textWaitingSince` (kept across attempts) and
`textRetryAt` and leaves the row `PENDING`; it does not rethrow. The gap is
`nextExtractionRetry`: two minutes, then as long as the wait so far, at most
two hours, and the last attempt on the 24th hour. The
`retry-waiting-attachments` sweep claims a due row by moving `textRetryAt` a
thirty-minute lease ahead and enqueues it. Any settled outcome clears both
columns. After 24 hours the row is `FAILED` with `extractorUnavailable`,
which every reader words as "could not be read" beside the existing retry.
The text read reports the wait as `waitingSince`, so the file bar says
"Wartet auf Texterkennung" and `exo_attachment_read_text` tells an agent that
calling again at once does not help.

Only a thrown engine waits. A file an engine read and found empty is
`noTextLayer` as before, and a storage error still goes to BullMQ.

**The admins hear about an outage, not about every file.** The
`retry-waiting-attachments` sweep keeps one `extraction_outage` row per
outage and decides with `decideOutage` from counts alone: the outage is
announced once a file has waited five minutes (so a container restarting once
wakes nobody), its end once nothing waits and the engine read at least one PDF
again (a queue emptied by giving up is not a recovery), and every batch of
files given up, which the extraction job counts on the open row. The messages
go as the push occasion `EXTRACTION` (ADR-052, device-switchable, admins
only), through the one sender ADR-111 made of it, and by push alone: the
Telegram line this decision first named was dropped on 2026-12-10, because
the hardened worker cannot reach the Hermes sender under `/home` (see the
amendment in ADR-111). They carry counts, never a file name, a workspace or text from a PDF.

**Five million characters, and a cut says where.** `ATTACHMENT_TEXT_MAX_CHARS`
is 5,000,000 (it was 400,000). Above it the text is cut as before, with
`textTruncated` and the page starts it still holds, and every reader now says
where it ends: the text read carries `truncatedAfterPage` (the last placed
page the stored text reaches; null for a correction, which has no pages), the
file bar says "PDF zu groß, Text endet nach Seite X", and
`exo_attachment_read_text` puts the same sentence above the text and above the
map alike. What the larger cap needs elsewhere was checked:

- The reading map (ADR-101) works on offsets and needs nothing; its range
  parameters are bounded by the same constant.
- The screening (ADR-096) asks one question per 60,000 characters, so a text at
  the cap is about 84 questions, roughly six cents at the measured price and a
  couple of minutes in the worker. Kept: a check that saw only part of the file
  has not checked it.
- The search does **not** follow. One `tsvector` holds at most one megabyte of
  lexemes, and a measured five million characters of text need about 3.8 MB,
  so `ATTACHMENT_SEARCH_TEXT_MAX_CHARS` stays at 200,000 per page. Searching the
  whole text needs an index of its own per attachment passage beside the page's
  projection; that is a change to the search adapter, the snippet and the
  located hit (ADR-100), and it is left open. (Amended by ADR-112, issue
  #387: that index now exists, and the search reads the whole text.)

## Consequences

- A Docling outage costs nothing and loses nothing: the files are read when it
  comes back, at the latest two hours later.
- A deployment that wants the hosted engine sees every call in the usage
  report ("PDF-Auslesen") and a cut answer as cut.
- A file waiting for 24 hours is a visible state rather than a log line.
- A text is cut only past five million characters, and then says so with its
  last page. The search still sees the first 200,000 characters per page
  (until ADR-112, which indexes the rest as passages of their own).
