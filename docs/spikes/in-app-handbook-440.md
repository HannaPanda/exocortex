# Spike: the handbook inside eXocortex (issue #440)

- Date: 2026-12-23
- Outcome: **no second copy in the application.** `/hilfe` stays the handbook's
  half inside eXocortex. What it lacks, the first steps of an area, may be added
  there from the same source.

## What is there already

`/hilfe` shows every function with the same text the handbook quotes: title,
summary, paragraphs, where to find it. It does so in eight languages, with a
search, a mark on what is new to the reader, and links to the function where one
can be written. `Ctrl + K` opens it, and the AI reads it with `exo_features`.

The handbook adds four things: an order for somebody who starts, steps through
a first task, a table of roles, and answers to common faults. That is about a
tenth of its text.

## The ways to bring the rest inside

| Way                                        | For it                                                | Against it                                                                                                                                                                                                            |
| ------------------------------------------ | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Show the Markdown files in the application | one source, no database                               | the functions would stand there twice, once translated and once in English; a renderer for repository Markdown and its links                                                                                          |
| Import the files as pages of a workspace   | found by search, commentable                          | every update has to spare what people changed; who may read it in which workspace; an English copy of the help in every search and in every answer of the AI; about 380,000 characters of text to embed per workspace |
| Link to the repository from the help page  | nothing to build, always current                      | leaves the application, English only; a deployment of its own may run an older version than the repository shows                                                                                                      |
| First steps per area in the catalogue      | translated, beside the functions, one source for both | about fourteen short texts to write in German first, a section on the help page                                                                                                                                       |

## Decision

1. The repository stays the source, and the handbook quotes the catalogue
   (`scripts/check-manual.mjs`). Nobody writes a function twice.
2. No import and no synchronisation into a workspace. It is the most work, and it
   puts text nobody wrote between people's own pages.
3. If the steps are wanted inside, they become catalogue texts of the help page's
   areas, and the chapters quote them as they quote the functions. That is a
   small piece of work of its own, not a condition for the handbook.

Links from a screen to its function need nothing new: `/hilfe#<id>` is a stable
address, because the id never changes.

## Care

- A new function: the registry's gate asks for its words, the handbook's gate
  for its place.
- A changed text: changed in the catalogue, translated, written into the chapter
  by the script.
- The steps, the table of roles and the fault list are written by hand. No gate
  can tell that they are out of date. Whoever changes how something is reached
  reads the chapter's first section.
