# The command palette

`Strg + K` opens one field that answers three kinds of question at once: which
page, which saved search, and which thing the application can do or open.
Pages come from the search adapter, saved searches from their list, and
everything else from the command registry described here (issues #115, #148).

It is a way into the whole application, not a side feature. CLAUDE.md rule 16
says a feature brings its palette commands in the same commit series, and
`scripts/check-palette-coverage.mjs` enforces the part of that a build can
count.

## Where the commands live

```
apps/web/src/components/palette/
  palette-command.ts       the types, PALETTE_GROUPS, PaletteContext, keywordsOf, fillScreen,
                           resolveMenus, nestedCommands, nestedHint
  registry.tsx             usePaletteCommands: the list of providers
  navigation-commands.tsx  PLACES: every screen one goes to by name
  settings-commands.tsx    the deployment's settings groups, one command per settings dialog group, the settings menu
  settings-addresses.ts    ?gruppe=, read by the admin settings page, and the old ?tab=
  shell-commands.tsx       capture, panels, "Kontextbereich öffnen → …", new chat, undo the chat's last run, focus, fullscreen, trash
  create-commands.tsx      a new page, database, project, saved search, a page from a template
  workspace-commands.tsx   "Arbeitsbereich wechseln → …" for every other workspace
  shared-with-me-commands.tsx "Mit mir geteilt öffnen → …", the pages other people shared with the reader
  favorite-commands.tsx    "Favorit öffnen → …" (only while there is one), and the open page's "Zu Favoriten hinzufügen"/"Aus Favoriten entfernen" (#309)
  chat-scroll-commands.tsx switching the AI chat between following an answer and staying at its start
  chat-model-commands.tsx  choosing the models the chat's model menu offers, and showing all of them again (#271)
  outline-preference-commands.tsx switching a pinned outline between its own column and lying over the text, opening the scale on hover, the line beside the caret's block (#238), the browser's spell check on or off (#294), short codes becoming symbols on or off (#380), and the code blocks' line numbers, offering the two modes that are not current (#321)
  time-format-commands.tsx the clock every time is written on: as the language does, 24 or 12 hours (#255)
  time-zone-commands.tsx   keeping the device's zone for the account, or following the device again (#328)
  motion-commands.tsx      how much the interface moves: off, subtle or more (#299)
  accent-commands.tsx      the accent colour the interface draws in: amber, red, violet or blue, offering the three that are not current (#371)
  overview-commands.tsx    on a workspace's start page: arranging it, going back to the default arrangement (#375), pinning a box and taking one off (#432); and "An Startseite anheften"/"Von Startseite lösen" for the open page or database view
  contributions.tsx        usePaletteContribution: commands a mounted surface offers
  palette-requests.tsx     usePaletteRequest: asking a control elsewhere to act
  page-commands.tsx        the open page's actions (body and top-bar menu), layout and move menus
  database-commands.tsx    the open database's rows and views, reminders on its date columns
  board-commands.tsx       the settings of a board's columns, for database-commands.tsx
```

A command is a `PaletteCommand`:

| Field      | Meaning                                                                                |
| ---------- | -------------------------------------------------------------------------------------- |
| `id`       | stable and unique across all providers; it is the row's key                            |
| `group`    | one of `PALETTE_GROUPS`: `page`, `create`, `actions`, `view`, `navigation`, `settings` |
| `label`    | from the catalogue, never inline                                                       |
| `keywords` | words somebody might type instead, one message separated by spaces                     |
| `icon`     | a `lucide-react` icon at `size-4 text-muted-foreground`                                |
| `hint`     | the shortcut doing the same thing, or where the target lives                           |
| `idle`     | offered before anything is typed; off by default, see below                            |
| `href`     | a place: rendered as a real link, so it opens in a new tab and can be copied           |
| `run`      | an action here: runs once the palette has closed and handed focus back                 |
| `children` | a menu: a second question, see below                                                   |

Whether a command is offered is decided by its provider from the
`PaletteContext` (open workspace, open page, deployment role, workspace role),
so the condition sits beside the command. A command that cannot work on the
current surface is not offered at all, rather than offered and refused.

## Adding something

**A new screen.** Add it to `PLACES` in `navigation-commands.tsx` with its
route pattern written as a literal (`screen: '/arbeitsbereich/:x/vorlagen'`,
`:x` for a dynamic segment, the same spelling the capability matrix uses), its
audience and an icon. Write `label` and `keywords` under
`shell.paletteCommands.navigation.<key>` in
`packages/i18n/src/messages/de/shell.json`. If nobody would ever type its name
to go there (a page reached by its title, a link somebody was sent), add it to
`SCREEN_EXEMPT` in the gate with the reason instead.

**A new settings group.** Nothing to register: the commands are derived from
`SETTING_GROUPS` in `apps/web/src/components/settings/setting-copy.ts`, and
each opens `/admin/einstellungen?gruppe=<group>`. Write its search words under
`shell.paletteCommands.settings.groups.<group>`; the gate refuses a group
without them.

**A new group of the settings dialog.** Add it to `SETTINGS_SECTIONS` in
`apps/web/src/components/settings-dialog/sections.ts` (issue #279); the
command is derived from that list and opens `?einstellungen=<group>` over the
page being read. Write its palette `label` and `keywords` under
`shell.paletteCommands.settingsSections.<group>`: the dialog's own search reads
the same words, so the palette and the dialog never disagree about what a word
finds. The gate refuses a group without them, and a settings screen that is
not a redirect into the dialog. docs/admin.md, "Where a new setting goes", has
the rest.

**A new domain of commands that needs nothing but the context** (a list of
places, a workspace's things). Write a provider module beside the others, a
plain function from `PaletteContext` and its translator to
`PaletteCommand[]`, and add it to the list in `registry.tsx`.

**Commands whose handlers live in a component** (the open page, a database,
anything with its own dialogs). Do not lift the dialogs into the shell. Build
the list in a module here, a pure function taking the object and a ref of
handlers, and offer it from the component with
`usePaletteContribution('<source>', commands)`: it is listed while the
component is mounted and gone when it unmounts. Memoize the list on the data
only and let `run` call through `useLatest(handlers)`, or every mutation state
change re-renders the shell. `page-commands.tsx` and `database-commands.tsx`
are the pattern.

**An action a control already owns** (a popover, a hidden file input, a
field to focus, the assistant's conversation). Add a `PaletteRequest`, let the
command `ask` it, and let the control answer with
`usePaletteRequest('<request>', handler, enabled)`. The control stays the only
implementation. A request asked while nobody listens waits two seconds for a
listener that is about to mount (a new chat opens the panel first), then is
dropped.

Then run `pnpm i18n:translate --all` for the new words.

## Menus: a command that asks a second question

A command with `children` is a menu, "Layout ändern → Breit" or "Seite
verschieben → Projekte → eXocortex → Architektur". Choosing it keeps the
palette open, shows the menus entered so far in front of the field, and lists
its choices; Backspace in the empty field goes up one level, and a click on
an entry of that trail goes back to it. A choice may be a menu itself, which
is how the move menu walks the page tree: a page with pages under it is a menu
whose first choice is the page itself.

- `children` is a function, called on every render while the menu is open.
  The palette remembers the ids it entered, not the menus, so a list that was
  still loading when it was entered fills in (`resolveMenus`).
- Typing inside a menu searches everything below it, with the way to a
  choice as its hint (`nestedCommands`, `nestedHint`). Pages, recent pages and
  saved searches are not searched there; the question is already narrower.
- `searchable: true` lets the choices answer a query typed at the top too, so
  "breit" or "second brain" is one Enter away. Right for a handful of named
  choices (widths, tabs, workspaces, views, templates), wrong for a tree, which
  would flood every search.
- `placeholder` is what the field says inside the menu, `empty` what an empty
  one says ("Vorlagen werden geladen …").

Use a menu instead of one command per variant whenever the variants are a
choice of the same thing. A variant that is also the common case can stay a
command of its own beside it.

## What it shows, and in which order

With nothing typed, the recently edited pages come first, then only the
commands marked `idle`, then the saved searches. Forty places underneath the
recent pages would bury the one list that needs no memory, so a place waits to
be asked for by name.

With something typed, matching commands come first, grouped as this page,
create, actions, view, navigation, settings, then saved searches, then pages. Matching is word by
word: every typed word has to be found in the label, the heading or one of the
search words, in any order, so "einst ki" finds the KI settings.

Only what works here is offered: a page somebody may only read gets the link
and the exports, an archived page only the way back, a database embedded in a
page offers nothing (three "Neue Zeile" would be indistinguishable), and a
command that changes the page is never offered to be refused.

## What stays out

Editor formatting (bold, headings, lists) belongs to the slash menu, where the
cursor is. The palette is for navigation, global actions, actions on the open
object and the application's functions.

## The gate

`node scripts/check-palette-coverage.mjs`, in `build.sh` among the hard gates:

- every `page.tsx` under `apps/web/src/app` is opened by a `screen:` in
  `navigation-commands.tsx` or excused in `SCREEN_EXEMPT` with a reason
- no command opens a screen that does not exist, and no exemption names one
- every key of `settings.groups` in the German catalogue has search words, and
  no search words are left for a group that is gone

It reads the source as text, like every gate here, so it runs before anything
is built. `scripts/gates.test.ts` proves each of these can still go red.
