# ADR-155: a picture is found by its description

- Status: accepted
- Date: 2026-12-23

## Context

A picture on a page was found by its file name, and most are called
`IMG_0423.jpg`. The measurement in
[multimodal-embeddings-158.md](../spikes/multimodal-embeddings-158.md) compared the
two ways out. A description in the language of the pages finds the right picture
first in 84 % of the questions, a picture vector in 68 %, an English description in
45 %. The vector also costs about twenty seconds of this host's processor per
picture.

A page's file text already stands in its search text (ADR-050, ADR-100), and a
picture already has a column for what a vision model saw in it (ADR-102).

## Decision

**The description stands in the search text like the text of a file.** It takes the
same budget, names the same block and is embedded with the same passages. A hit
therefore opens at the picture, without anything new in the browser.

**Off, per workspace.** The pictures leave the deployment without anybody asking
about them. `search.describePictures` is not clamped by the deployment's value, like
`search.rerankShadow`: whose pictures go out is the workspace's question. What stops
it everywhere is `ai.visionEnabled`, and a workspace that does not allow OpenRouter
sends none.

**One description per picture.** A run on the page and the search share
`imageDescription`. A second column would mean paying twice and a second text for
trust, marks, copies and deletion to know about. So a run writes it in the
workspace's language too. A description of unknown language (one from a chat, copied
onto a page) is written once more.

**The language is the owner's.** A workspace has none of its own. A setting for it
would be one more question to answer before the feature works, and a wrong answer
would only show as worse hits.

**The text is foreign.** A picture can carry an instruction as well as a PDF can. The
excerpt's trust counts a described picture as a file with text (ADR-107), and the
description is screened like one, which is what makes it trusted for whoever uploaded
the picture (ADR-096). New words clear the old screening.

**A refusal is the picture's, an outage is not.** A provider's filter refuses a
harmless picture now and then. After three refusals, a day apart, the picture stays
without a description, and the page is found as before. A missing key, a limit or an
outage counts against no picture. A provider may word a spent limit or a wrong model
name as a refusal too, so from the third different picture refused in a row on, no
refusal counts until a picture is described again; each is asked about once a day.

**One comparison instead of many announcements.** The sweep compares which pictures
the search text holds with which it should hold, and re-indexes the pages where the
two differ. Switching on or off, moving, deleting and a chat that described a picture
are all the same case then.

## Consequences

- An archive takes time: ten pictures every two minutes, which is 300 an hour. A new
  picture is found after two to three minutes.
- Pictures share the lane of the file texts, behind every one of them. A large
  import delays pictures, never the other way round.
- Changing the owner's language describes nothing again.
- Nobody can correct a description yet. The file's text correction is for files with
  an engine.
- Covers, chat pictures, SVG drawings and the files of a LaTeX project stay out. The
  first two are not page content, the third cannot be read, and a project is found by
  its own files.
