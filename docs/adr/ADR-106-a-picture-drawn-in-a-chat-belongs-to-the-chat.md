# ADR-106: A picture drawn in a chat belongs to the chat

- Status: accepted
- Date: 2026-12-03
- Relates to: ADR-090 and ADR-091 (a picture is paid for and counted like a
  run; an unreadable key stops it), ADR-095 (a chat picture is an attachment
  of its conversation), ADR-014 (a processor writes through the API),
  ADR-089 (which tools a run is offered), issue #350

## Context

Stefan asked for what other chat assistants do: ask the chat for a picture
and get one, then edit a picture he attached ("remove the spot on my
portrait"). eXocortex already draws page covers (ADR-090), and a chat
already carries pictures a person attached (ADR-095), but the assistant had
no way to draw one and nowhere to put it.

Three things had to be decided: where a drawn picture lives, how the chat
shows it, and how an agent outside the chat reaches the same thing.

## Decision

1. **One route, one queue, the cover's rules.** `POST /api/ai/images` takes
   a description and, optionally, a page. The API decides where the picture
   goes and who pays, then waits for the `image-generation` job
   (`enqueueAndWait`, 150 s) like a title suggestion, because only the
   worker reads a workspace's own key. Everything ADR-090 and ADR-091
   decided for covers holds: the paying workspace's own key first, a refused
   or unreadable key ends the picture with that reason and nothing steps in,
   every picture asked of a model is one `ai_run` of kind IMAGE, and a
   failure is never retried. The model gets the words alone
   (`framing: 'free'`); the banner frame is the cover's.
2. **Without a page, the picture goes into the asking run's chat.** The run
   is read from the signed `runId` of the service token, never from the
   request, and its conversation receives the picture. The run's workspace
   pays, like everything else the run spends. A caller that is no run in a
   chat (the browser, an external agent) has to name a page, or the route
   answers `ai_image_target_required`.
3. **A chat picture is a conversation attachment marked with its run.** The
   worker uploads it through the ordinary chat upload as the person who
   asked, with `generatedByRunId` naming the run; the API checks that the
   run is the conversation's and the uploader's. The file is never bound to
   a message, so it never reaches a prompt as a picture the person sent
   (ADR-097 labels those as the person's) and is not described or screened.
   The sweep for unsent chat files and the per-message limit leave it alone;
   it goes when its conversation goes, like every chat file.
4. **Shown under the run, above its answer.** The conversation's read hands
   the pictures back as `runPictures`, per run, and the chat draws them
   under the run's checklist (`RunPictures`), never folded: they are what
   the run was asked for. Each opens large, downloads, and goes into the
   open page: a copy onto that page (`POST /api/attachments/:id/copy`) and
   one edit in the open editor, so Strg+Z takes it back.
5. **Agents reach the same through two tools.** `exo_image_generate` is in
   `core` on both surfaces: asking a chat for a picture is a first-order
   request, and a domain of its own would be a reworded router (ADR-089)
   for one tool. With a page it draws a file of that page and answers with
   the address to embed. `exo_attachment_copy` copies any file the caller
   can read onto a page they can change, which is how a chat picture
   becomes part of a page from outside the browser.

6. **Changing a picture is drawing with a picture beside the words.**
   `sourceAttachmentId` names a picture the caller can read (one attached
   in the chat, one a run drew, one on a page). The API refuses one that is
   not a raster picture; the worker reads it again as the person, through
   the same image read an agent gets (`GET /api/attachments/:id/image`,
   at most 1568 pixels), and sends it to the image model as an image part
   beside the words and a sentence asking for an edit. A picture that
   cannot be read ends the request before anything is paid. A provider that
   refuses the request before answering (400, 404, 415, 422) is an image
   model that draws but cannot edit, and the answer says exactly that
   (`edit_unsupported`) instead of "failed". The original is never touched:
   the result is a new picture under the same rules as a drawn one. The
   chat names the ids of the pictures attached to a message, outside the
   fence, so the assistant can name the one to change.

## Consequences

- A chat picture is deliberately not part of the chat's context: the run
  that drew it knows what it asked for from its own tool result, and a
  later run that should see it again is given it by the person, who can
  attach it like any picture.
- The tool is mutating, so a run that has read foreign text (ADR-030) or
  runs under `propose` or `read_only` (ADR-070) draws nothing.
- An `ai_run` of kind IMAGE for a chat picture names the chat's page, or
  none, never the conversation: the chat reads its newest run from
  `ai_run`, and a picture is not a run of the chat.
