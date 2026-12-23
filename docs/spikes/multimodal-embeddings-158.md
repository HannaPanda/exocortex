# Finding pictures, sound and scans by meaning (issue #158)

Measured on 2026-12-23 on the shared deployment host.

**Result: no multimodal embeddings for now. A picture is found better, and with
no new model, through a description in the reader's language.** The multimodal
model works and would even share the index, but one picture costs about twenty
seconds of this host's processor, and among ordinary pages it finds fewer
pictures.

## What was compared

38 free photographs from the German Wikipedia, one per everyday subject, and one
German question for each that does not name the subject ("Vögel im Frack, die
nicht fliegen können"). Each question was asked twice: among the pictures alone,
and among the pictures and 60 German texts of the feature catalogue. The second
is what a search here does. No picture and no question of a person is in it.

| Way                                            | Pictures alone: first / five | Among texts: first / five |
| ---------------------------------------------- | ---------------------------- | ------------------------- |
| Picture vector, EmbeddingGemma 2 440m, local   | 87 / 100 %                   | 68 / 84 %                 |
| English description, EmbeddingGemma 2, local   | 89 / 97 %                    | 47 / 68 %                 |
| English description, text-embedding-3-small    | 89 / 97 %                    | 45 / 76 %                 |
| **German description, text-embedding-3-small** | 84 / 95 %                    | **84 / 95 %**             |

One picture is 2.6 points, so the first column shows no difference. The second
does. An English description loses to German texts because the language counts in
the similarity. The descriptions are what `ai.visionModel` already writes for a
chat, with "Write in German" added. Vectors only: full text, which would find
words of a description too, was left out.

What this does not show: screenshots, diagrams and scans, where the text in the
picture matters. A description quotes that text and full text then finds it; a
picture vector has no such second way.

## What it costs

| Variant | Reads         | Disk   | Memory with a picture | One picture  | A short text |
| ------- | ------------- | ------ | --------------------- | ------------ | ------------ |
| `270m`  | text          | 303 MB | 0.8 GB (text)         | not possible | 1.0 s        |
| `440m`  | text, picture | 671 MB | 1.3 GB                | 21 s         | 1.0 s        |
| `740m`  | all           | 1.3 GB | 1.8 GB                | 29 s         | 0.3 to 1.0 s |

Ollama 0.40.25, no graphics card, two or three processors beside a running build,
so the times are an upper bound and the order is what counts. The `740m` time is
one picture. On an 8 GB host the 440m variant is one more gigabyte and hours of
processor time for an archive of photographs.

A description costs about 0.00008 USD (38 pictures: 0.3 cents). One of the 38,
a tent, was refused by the provider's content filter in one of two runs. Such a
picture stays without a description, and a search must be able to live with it.

## Two facts worth keeping

- **The variants share one index for text.** The same question gave the same
  vector from 270m, 440m and 740m (cosine 1.0000). Whoever starts with 270m can
  add pictures later without reading a page again. This holds for these three
  builds of one release, with the same wording and length.
- **The serving stack can do more than its documentation says.** Ollama's
  `/api/embed` takes `{ "image": <base64> }` and `{ "audio": <base64> }`; its web
  page names strings only. Pictures have been resized as the model expects since
  2026-12-04. Video is not in the interface. Audio was not measured.

## What each kind of file needs

| File         | Today                                        | Better way                                                                      |
| ------------ | -------------------------------------------- | ------------------------------------------------------------------------------- |
| Picture      | not found, whatever it shows                 | a description in the search text                                                |
| Scanned PDF  | text by recognition (ADR-050), found by page | nothing. A page picture would say less than its text                            |
| Sound, video | not found                                    | a transcript, which could be read, quoted and searched. A vector shows no words |

This deployment holds 56 pictures on pages beside 146 covers, which nobody
searches for. Eight of all 207 have a description, because a chat looked at them.

## If a picture vector is wanted one day

- **Provider:** `EmbeddingProvider` gets a second, optional method for media. The
  text path stays as it is, and a provider without the method simply has no
  picture vectors.
- **Rows:** one row per file beside the page's rows, under
  `blockId = 'asset:<attachmentId>'`, folded to its page like a passage (ADR-034).
  The content hash is the file's checksum, so nothing is computed twice.
- **Rights:** the page's. A chat picture is on no page and gets no row.
- **Place:** the block that shows the file, found like an attachment hit
  (ADR-100). For sound and video a start time as well.
- **Deletion:** with the file, and out of the search while it is in the trash
  (ADR-132).
- **Switch:** off by default, only offered with a local model that can read
  pictures. Text search never waits for it.

## Next step

A picture's description belongs in its page's search text, written in the
workspace's language, off by default because the picture leaves the deployment.
Everything around it exists: the description's column, the vision model, its
usage row, the attachment text in the search projection and the trust of a file's
text. That is a small issue of its own, and it needs no new service.

Look at picture vectors again when a host has a graphics card, or when somebody
needs "more like this picture", which a description cannot answer.

## Sources

[Model card](https://gemma.ai/models/embeddinggemma/model-card-v2/) ·
[Ollama's request type](https://github.com/ollama/ollama/blob/main/api/types.go) ·
[picture size in Ollama](https://github.com/ollama/ollama/pull/20157) ·
[the text benchmark](local-embeddings-157.md)
