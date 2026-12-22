/**
 * Which part of the product a tool belongs to, and which parts one task needs
 * (issue #121).
 *
 * The catalogue is 172 tools and 144,285 characters of JSON schema. An MCP
 * client pays that once, at the handshake. The built-in loop pays it *per
 * turn*: roughly 40,000 tokens of tool definitions in front of a system prompt
 * of 600 to 1,600, on every exchange, whatever the task. A run of four turns
 * therefore spent 160,000 tokens describing tools it was never going to call.
 *
 * So the worker is handed a subset. Three rules make that safe:
 *
 * 1. **This is not a permission.** Every tool stays in the catalogue, stays
 *    executable, and stays governed by the service token, the mutation policy
 *    and the workspace's settings exactly as before. A domain that is not
 *    offered is a domain the model was not *told* about. Nothing here may ever
 *    be read as a security boundary, or the day somebody widens the selection
 *    for convenience they widen an authorization too.
 * 2. **The selection is deterministic and free.** Keywords over the task text,
 *    no model call, no round trip. A wrong guess costs one extra turn, a
 *    classification call costs one request on every run.
 * 3. **There is a way back.** `exo_toolbox` is in the always-on set: it names
 *    the domains that exist and opens one, so a task the keywords missed is one
 *    call from what it needs rather than stuck.
 *
 * `core` and `pages` are always offered. Not because keywords could not
 * describe them, but because this product is a workspace of pages: reading,
 * writing and moving them is what almost every task is, and the recovery call
 * would be the common case rather than the exception.
 */

import { type AnyToolDefinition, TOOL_DOMAINS, type ToolDomain } from './tool.js';

/**
 * The domains every run is offered, whatever it was asked to do.
 *
 * Kept as small as it can be while leaving the everyday task whole: navigate,
 * search, read, write, edit, move. Everything else is a specialism that a task
 * either names or does not need.
 */
export const ALWAYS_OFFERED_DOMAINS: readonly ToolDomain[] = ['core', 'pages'];

/**
 * The domains whose capabilities `/api/mcp/compact` carries: the everyday work
 * of a workspace and nothing that configures it.
 *
 * ChatGPT refuses a connector whose `tools/list` is the whole catalogue (242
 * tools, 309 KB in November 2026): the OAuth flow, `initialize` and the list
 * all succeed, and it then reports that the connection could not be verified
 * and revokes the token. A connector created while the catalogue was small
 * kept working on its cached list, which is why this surfaced only on a
 * reconnect. Around 60 tools and 64 KB is accepted.
 *
 * Since issue #401 a domain here is not listed whole. What the endpoint lists
 * of it is the tools its dispatchers cannot run (anything that removes or
 * cannot be undone, `compact-executable.ts`), so none of them is lost, plus
 * the everyday ones in `COMPACT_ENDPOINT_EVERYDAY`. The rest of these domains
 * is found with `exo_tool_search` and run through `exo_tool_read` or
 * `exo_tool_write`. The list had grown from 77 tools and 85 KB to 95 and
 * 117 KB without anybody deciding it, because whole domains came along.
 *
 * `calendars` is not here, and its tools are withheld from the dispatchers as
 * well (criterion 3 in `compact-executable.ts`): connecting a calendar account
 * takes a password, and a model never handles one (ADR-109).
 *
 * As with the domains above, this is what the client is told about and never
 * an authorization: the token and its scopes decide what a call may do.
 */
export const COMPACT_ENDPOINT_DOMAINS: readonly ToolDomain[] = [
  'core',
  'pages',
  'databases',
  'databaseStructure',
  'comments',
  'history',
  'lifecycle',
  'inbox',
  'templates',
];

/**
 * The tools of `COMPACT_ENDPOINT_DOMAINS` the compact endpoint lists although
 * its dispatchers could run them (issue #401): what a chat client reaches for
 * in nearly every conversation, where a search first would cost a round trip
 * each time. Chosen by use: 2,876 calls of the OAuth connector between August
 * and December 2026, of which reading, searching, writing and creating pages
 * and the tree were nine in ten. A tool used a handful of times is left to the
 * search; the size gate in `compact-executable.test.ts` keeps this list honest.
 */
export const COMPACT_ENDPOINT_EVERYDAY: readonly string[] = [
  // Finding and reading: 998 page reads, 581 searches, 175 tree reads, 148
  // workspace lists, 88 block reads; the server instructions name all of them.
  'exo_list_workspaces',
  'exo_search',
  'exo_page_tree',
  'exo_page_read',
  'exo_page_block_read',
  'exo_rules_load',
  // Writing: 432 writes, 193 new pages, and the narrow writes and the filing
  // the instructions ask for before a page is created or grows.
  'exo_page_create',
  'exo_page_block_update',
  'exo_page_patch',
  'exo_page_section_write',
  'exo_page_extract_section',
  'exo_page_suggest_parent',
  'exo_page_move',
  // Databases: reading one, adding to it and the two structure writes a chat
  // client asked for most (eight new columns, eight new options).
  'exo_database_schema',
  'exo_database_query',
  'exo_database_row_create',
  'exo_database_property_create',
  'exo_database_option_create',
];

/**
 * Tools `/api/mcp/compact` lists although their domain is not in
 * `COMPACT_ENDPOINT_DOMAINS`, each with its reason (issue #212).
 *
 * Listed rather than left to the dispatchers when a tool reaches the open web:
 * `exo_tool_write` cannot say `openWorldHint` of one call without saying it of
 * all of them (criterion 5 in `compact-executable.ts`), while a listed tool
 * carries its own annotations. `exo_clip` is the precedent, listed through the
 * inbox domain. A whole domain is not added for one tool, because every tool
 * costs the connector's list budget.
 */
export const COMPACT_ENDPOINT_ALSO_LISTED: Readonly<Record<string, string>> = {
  exo_attachment_upload_url:
    'The only way a chat client puts a picture it found on the web onto a page: it has the ' +
    'address, never the bytes, and every write warning about a foreign image names this tool. ' +
    'The fetch is the attachment route’s own (ADR-033 check per hop, the socket pinned to the ' +
    'judged address, a size cap), not the research search or browser.',
  exo_attachment_embed_urls:
    'The same import for several pictures, embedded at a named block in the same call (issue ' +
    '#212): what a chat client asked to show photos from the web on a page needs, in one step. ' +
    'It composes the import above with the ordinary block or page write, so it reaches nothing ' +
    'the two do not.',
};

/** The names of `COMPACT_ENDPOINT_ALSO_LISTED`, for `toolsFor`. */
export const COMPACT_ENDPOINT_ALSO_LISTED_NAMES: readonly string[] = Object.keys(
  COMPACT_ENDPOINT_ALSO_LISTED,
);

/**
 * What each domain is, in the words the model is shown when it asks.
 *
 * German, because it is read by the model inside a German prompt and by a
 * person in the run's log line. The keywords beside it are what switch the
 * domain on; they are lowercase substrings rather than words, because German
 * compounds ("Datenbankansicht", "Freigabelink") would slip past a word
 * boundary, and because a false positive costs a few hundred tokens where a
 * false negative costs a whole turn.
 */
interface DomainSpec {
  label: string;
  keywords: readonly string[];
}

const DOMAIN_SPECS: Readonly<Record<ToolDomain, DomainSpec>> = {
  core: {
    label: 'Navigieren, suchen, lesen, Regeln laden. Immer verfügbar.',
    keywords: [],
  },
  pages: {
    label: 'Seiten anlegen, schreiben, gezielt ändern, umbenennen, verschieben. Immer verfügbar.',
    keywords: [],
  },
  history: {
    label: 'Snapshots, Versionsvergleich, Änderungsverlauf, Wiederherstellen.',
    keywords: [
      'snapshot',
      'version',
      'wiederherstell',
      'zurückroll',
      'zurückgeroll',
      'rückgängig',
      'verlauf',
      'historie',
      'vergleich',
      'diff',
      'restore',
      'revert',
      'vorheriger stand',
    ],
  },
  lifecycle: {
    label: 'Archivieren, in den Papierkorb legen, endgültig löschen.',
    keywords: [
      'archiv',
      'papierkorb',
      'lösch',
      'loesch',
      'delete',
      'trash',
      'entsorg',
      'endgültig weg',
      // "die leeren Sachen kannst du erstmal entfernen" offered core and pages
      // only, and the run renamed a page fifteen times instead (2026-10-23).
      // Jev decides first, but these are its fallback and still have to hold.
      'entfern',
      'wegräum',
      'wegraeum',
      'weg damit',
      'aufräum',
      'aufraeum',
      'remove',
    ],
  },
  appearance: {
    label: 'Titelbild, Layout, Beschreibung und KI-Regel einer Seite, Übersichtsseiten.',
    keywords: [
      'titelbild',
      'cover',
      'layout',
      'übersichtsseite',
      'uebersichtsseite',
      'overview',
      'ki-regel',
      'seitenbreite',
      'beschreibung',
      'darstellung',
    ],
  },
  inbox: {
    label: 'Eingang, schnelles Erfassen, Web-Clips.',
    keywords: ['eingang', 'inbox', 'erfass', 'capture', 'clip', 'lesezeichen', 'bookmark'],
  },
  comments: {
    label: 'Kommentare an Seiten und Blöcken.',
    keywords: ['kommentar', 'comment', 'anmerkung', 'rückmeldung an der stelle'],
  },
  // Split in three by issue #401: the entries of a database are most of what
  // a task does with one (68 queries and 55 row updates in 30 days against 11
  // new columns), while building one was two thirds of the 42,000 characters
  // every database task carried.
  databases: {
    label:
      'Datenbankeinträge: Einträge abfragen, filtern, zählen, lesen, anlegen, ändern, ' +
      'duplizieren, in den Papierkorb legen; das Schema einer Datenbank lesen.',
    keywords: [
      'datenbank',
      'database',
      'datensatz',
      'collection',
      'notion',
      'tabelle',
      'datenbankzeile',
      'datenbankeintr',
      'eigenschaft der zeile',
    ],
  },
  databaseStructure: {
    label:
      'Aufbau von Datenbanken: neue Datenbank anlegen, Spalten und Auswahloptionen, Ansichten ' +
      '(Filter, Sortierung, Gruppierung, Kanban), Beschreibung, KI-Spalten und ihre Läufe, ' +
      'Erinnerungen an Datumsspalten.',
    keywords: [
      'neue datenbank',
      'datenbank anleg',
      'datenbank erstell',
      'new database',
      'create a database',
      'spalte',
      'column',
      'rollup',
      'formelspalte',
      'auswahloption',
      'datenbankansicht',
      'tabellenansicht',
      'neue ansicht',
      'board',
      'gruppier',
      'grouped by',
      'kanban',
    ],
  },
  calendars: {
    label:
      'Kalender: Termine eines Tages nachsehen (sie stehen in den Datenbanken, in die verbundene ' +
      'CalDAV-Kalender gespiegelt werden), Kalenderkonten ansehen, abgleichen, trennen.',
    keywords: ['kalender', 'calendar', 'caldav', 'termine', 'appointment'],
  },
  attachments: {
    label:
      'Dateien hochladen, Bilder aus dem Netz holen und einbetten, Bilder ansehen, Text lesen und ' +
      'korrigieren, Dateien herunterladen.',
    keywords: [
      // "Beschreib das Bild" is the whole task, and it names no file (#204).
      'bild',
      'foto',
      'screenshot',
      'grafik',
      'diagramm',
      'image',
      'picture',
      'photo',
      'herunterlad',
      'download',
      'anhang',
      'anhäng',
      'anhaeng',
      'datei',
      'hochlad',
      'upload',
      'attachment',
      'pdf lesen',
      'eingescannt',
      'extrahiert',
    ],
  },
  templates: {
    label: 'Seitenvorlagen anlegen und anwenden.',
    keywords: ['vorlage', 'template'],
  },
  savedQueries: {
    label: 'Gespeicherte Suchen, Smart Views, Abfrageblöcke.',
    keywords: ['gespeicherte suche', 'smart view', 'abfrage', 'saved query', 'suchblock'],
  },
  workItems: {
    label:
      'Aufträge: delegierte Arbeit mit Ziel, Status, Bearbeiter, Ergebnis, Läufen und Arbeitsständen; ' +
      'Agentenprofile, unter denen die eingebaute KI daran arbeitet.',
    keywords: [
      'auftrag',
      'arbeitsstand',
      'arbeitsständ',
      'aufträg',
      'auftraeg',
      'delegier',
      'akzeptanzkriter',
      'work item',
      'work_item',
      'workitem',
      'agentenprofil',
      'agent profile',
      'agent-profil',
    ],
  },
  attention: {
    label: 'Was auf einen Menschen wartet: Rückfragen, Entscheidungen, Freigaben, Prüfungen.',
    keywords: [
      'aufmerksamkeit',
      'rückfrag',
      'rueckfrag',
      'nachfragen',
      'entscheidung',
      'wartet auf mich',
      'wartet auf dich',
      'braucht mich',
      'exo_attention',
      'attention',
    ],
  },
  changesets: {
    label:
      'Änderungsvorschläge: Seitenänderungen vorschlagen statt schreiben, einreichen und nachsehen, was übernommen wurde.',
    keywords: [
      'vorschlag',
      'vorschläg',
      'vorschlaeg',
      'vorschlagen',
      'changeset',
      'exo_changeset',
      'zur prüfung',
      'zur freigabe',
    ],
  },
  evals: {
    label:
      'Evals: gespeicherte Agentenaufgaben mit Prüfungen, gegen Modelle und Anbieter wiederholt und verglichen.',
    keywords: [
      'eval',
      'testfall',
      'testfäll',
      'benchmark',
      'modellvergleich',
      'modelle vergleich',
      'regressionstest',
      'replay',
      'exo_eval',
    ],
  },
  workflows: {
    label:
      'Agenten-Workflows: versionierte Graphen aus Auslösern, Agentenschritten, Bedingungen, Verzweigungen und Freigaben, mit ihren Läufen.',
    keywords: ['workflow', 'ablaufgraph', 'orchestrier', 'exo_workflow', 'knoten und kanten'],
  },
  shares: {
    label: 'Freigaben und öffentliche Links.',
    keywords: ['freigab', 'freigeb', 'teilen', 'geteilt', 'share', 'öffentlicher link', 'zugriff'],
  },
  entities: {
    label: 'Entitäten: Personen, Organisationen und ihre Verknüpfungen.',
    keywords: ['entität', 'entitaet', 'entity', 'kontakt', 'organisation', 'personenprofil'],
  },
  memory: {
    label: 'Agenten-Gedächtnis, Fakten, Postfach zwischen Agenten, Sitzungen.',
    keywords: [
      'gedächtnis',
      'gedaechtnis',
      'erinner',
      'memory',
      'merk dir',
      'postfach',
      'agentensitzung',
      'faktenschicht',
    ],
  },
  chats: {
    label:
      'Frühere Unterhaltungen (was in einem Chat schon besprochen wurde), KI-Läufe und ihr Verbrauch.',
    keywords: [
      'unterhaltung',
      'konversation',
      'chatverlauf',
      'besprochen',
      'gesprochen',
      'im chat',
      'ki-lauf',
      'ai run',
      'verbrauch',
      'kosten',
      'token',
    ],
  },
  automations: {
    label: 'Automationen: Auslöser, Aktionen, Zeitpläne, Läufe.',
    keywords: [
      'automatis',
      'automation',
      'auslöser',
      'trigger',
      'zeitplan',
      'geplant',
      'cron',
      'webhook',
      'regelmäßig',
    ],
  },
  notifications: {
    label:
      'Push-Geräte, Benachrichtigungen, die Telegram-Verknüpfung, die Sprache der Oberfläche, das Aussehen der Wissenskarte, die eigenen Favoriten, die an die Startseite angehefteten Boxen und der Export der eigenen Daten.',
    keywords: [
      'benachricht',
      'push',
      'notification',
      'gerät',
      'sprache',
      'language',
      'englisch',
      'wissenskarte',
      'aussehen',
      'bloom',
      'leucht',
      'favorit',
      'lesezeichen',
      'datenexport',
      'meine daten',
      'dsgvo',
      'datenauskunft',
      'telegram',
      'startseite',
      'anheft',
      'angeheftet',
    ],
  },
  projects: {
    label: 'LaTeX-Projekte: Dateien, Übersetzungsläufe, Diagnosen, Archive.',
    keywords: ['projekt', 'latex', 'bibtex', 'kompilier', 'übersetzungslauf', 'quelldatei', '.tex'],
  },
  render: {
    label: 'Seiten als PDF rendern, Rendervorlagen.',
    keywords: ['render', 'pdf erzeugen', 'pdf export', 'drucken', 'veröffentlichen als'],
  },
  web: {
    label: 'Im Web suchen und Webseiten lesen.',
    keywords: [
      'recherch',
      'internet',
      'im web',
      'online',
      'suchmaschine',
      'webseite',
      'website',
      'http',
      'url',
    ],
  },
  // Chosen by its words alone, never by the routing (`mentionsFigures`): the
  // questions of the routing are measured as they are (ADR-089).
  figures: {
    label: 'Interaktive Figuren im Chat und auf Seiten: Rechner, Regler, Schrittbilder.',
    keywords: [
      'interaktiv',
      'interactive',
      'rechner',
      'calculator',
      'regler',
      'slider',
      'simulation',
      'simulier',
      'simulat',
      'animier',
      'animat',
    ],
  },
  // Never chosen by keywords or by the routing: one tool, offered from the
  // start wherever `ai.codeExecutionEnabled` is on and the profile allows it
  // (issue #209, ADR-144). A task seldom says that it needs a calculation.
  code: {
    label: 'Python ausführen: rechnen und Daten auswerten.',
    keywords: [],
  },
  // Never chosen by keywords: the worker offers a run the approved tools of
  // its workspace's servers whenever the run's profile allows this domain
  // (issue #196, ADR-086), up front when they are small, named or carried,
  // otherwise once `exo_toolbox` opens them, which the worker answers itself
  // (issue #393, ADR-124).
  external: {
    label:
      'Werkzeuge externer MCP-Server, die eine Besitzerin des Arbeitsbereichs freigegeben hat.',
    keywords: [],
  },
  admin: {
    label: 'Einladungen, Benutzerkonten, Arbeitsbereich umbenennen.',
    keywords: [
      'einlad',
      'einladung',
      'benutzerkonto',
      'nutzerkonto',
      'konto sperren',
      'deaktivier',
      'arbeitsbereich umbenennen',
      'workspace umbenennen',
      'werkzeugnutzung',
      'werkzeugaufrufe',
      'schattenmodus',
      'entscheidungsmodell',
    ],
  },
};

/**
 * Domains that are of no use without another one, which is then offered with
 * them on every path: Jev's choice, the keywords and an `exo_toolbox` opening
 * (issue #401). Changing how a database is built needs its column and option
 * ids, and those are read with `exo_database_schema`, which lives with the
 * entries. A calendar's appointments are rows of the database its account
 * mirrors them into, so they are read with `exo_database_query`. A profile
 * still narrows the result: a companion it does not allow stays closed.
 */
export const COMPANION_DOMAINS: Readonly<Partial<Record<ToolDomain, readonly ToolDomain[]>>> = {
  databaseStructure: ['databases'],
  calendars: ['databases'],
};

/** `domains` with their companions, in `TOOL_DOMAINS` order. */
export function withCompanionDomains(domains: Iterable<ToolDomain>): ToolDomain[] {
  const chosen = new Set<ToolDomain>(domains);
  for (const domain of [...chosen]) {
    for (const companion of COMPANION_DOMAINS[domain] ?? []) chosen.add(companion);
  }
  return TOOL_DOMAINS.filter((domain) => chosen.has(domain));
}

/** What a domain is, for the toolbox listing and for a log line. */
export function domainLabel(domain: ToolDomain): string {
  return DOMAIN_SPECS[domain].label;
}

/**
 * The words that switch a domain on, for `exo_tool_search` to look through
 * as well (issue #265): a word that selects the domain for the built-in loop
 * is a word that should find its tools for a client searching for one.
 */
export function domainKeywords(domain: ToolDomain): readonly string[] {
  return DOMAIN_SPECS[domain].keywords;
}

export interface ToolSelectionInput {
  /**
   * What the run was asked to do: the user's own words, nothing else. The
   * system prompt is deliberately not part of it -- it names every ON_DEMAND
   * rule page in the workspace, so it would switch half the domains on for
   * every run and the selection would stop selecting.
   */
  text: string;
  /**
   * Domains the caller already knows are needed, whatever the words say. The
   * one that exists today is an open database view: the page on screen *is* a
   * database, so the tools for it are needed before anybody mentions one.
   */
  required?: readonly ToolDomain[];
}

/**
 * The domains one run is offered, always including `ALWAYS_OFFERED_DOMAINS`.
 *
 * Returned in `TOOL_DOMAINS` order rather than in the order they matched, so
 * two runs of the same task produce the same list and a stored one can be
 * compared with another.
 */
export function selectToolDomains(input: ToolSelectionInput): ToolDomain[] {
  const haystack = input.text.toLowerCase();
  const chosen = new Set<ToolDomain>([...ALWAYS_OFFERED_DOMAINS, ...(input.required ?? [])]);
  for (const domain of TOOL_DOMAINS) {
    if (chosen.has(domain)) continue;
    if (DOMAIN_SPECS[domain].keywords.some((keyword) => haystack.includes(keyword))) {
      chosen.add(domain);
    }
  }
  return withCompanionDomains(chosen);
}

/** Whether the words of a task ask for an interactive figure (issue #424). */
export function mentionsFigures(text: string): boolean {
  const haystack = text.toLowerCase();
  return DOMAIN_SPECS.figures.keywords.some((keyword) => haystack.includes(keyword));
}

/** The tools of `tools` that belong to one of `domains`. */
export function toolsInDomains(
  tools: readonly AnyToolDefinition[],
  domains: readonly ToolDomain[],
): AnyToolDefinition[] {
  const wanted = new Set(domains);
  return tools.filter((tool) => wanted.has(tool.domain));
}

/**
 * The domain an `exo_toolbox` call asked for, or `null`.
 *
 * Here rather than beside the tool, because the caller that has to act on it
 * is the worker's loop: the catalogue can describe a domain, only the loop can
 * offer one (issue #121).
 */
export function openedDomain(argumentsJson: string): ToolDomain | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsJson) as unknown;
  } catch {
    return null;
  }
  const domain = (parsed as { domain?: unknown } | null)?.domain;
  return TOOL_DOMAINS.find((known) => known === domain) ?? null;
}

/**
 * The catalogue domains `exo_toolbox` lists and can open. `external` is not
 * one of them: its tools are not in the catalogue, and the loop opens them
 * itself, naming them in the prompt rather than in this list (issue #393,
 * ADR-124).
 */
export const OPENABLE_DOMAINS: readonly ToolDomain[] = TOOL_DOMAINS.filter(
  (domain) => domain !== 'external',
);

/**
 * How a question about what the assistant can do is answered (issue #393).
 * Two runs asked whether the database tools now take names instead of ids;
 * they asked the feature list eight and fourteen times, one of them wrote to
 * a real row three times to find out, and the answer stood in the tool's own
 * description all along. Said whatever the offer is, because the closed
 * domains are not what it is about. A request phrased as a question stays a
 * request: that sentence is what keeps the rule from refusing legitimate
 * writes.
 */
export const CAPABILITY_QUESTION_RULE =
  '- Fragt die Person, ob du etwas kannst, ob etwas geht oder ob sich an deinen Werkzeugen ' +
  'etwas geändert hat, ist das eine Auskunft. Maßgeblich sind die Beschreibungen und ' +
  'Eingabeschemata in deinen Werkzeugdefinitionen; fehlt dir der Bereich, schalte ihn frei ' +
  'und lies sie dort. exo_features beschreibt die Installation für Menschen und ergänzt das ' +
  'nur; ein, zwei Abfragen mit treffenden Wörtern reichen. Beantworte so eine Frage lesend: ' +
  'probiere nichts durch Schreiben aus, auch nicht mit Zurücksetzen danach, außer die Person ' +
  'bittet ausdrücklich um einen Versuch und sagt, woran. Fehlt dir ein Beleg, sag, was ' +
  'unsicher bleibt, statt weiterzusuchen. Eine Bitte in Frageform („Kannst du bei Film X den ' +
  'Status ändern?“) ist dagegen ein Auftrag: erledige ihn.';

/**
 * What the run is told about its own tool offer, before the first turn
 * (issue #206).
 *
 * The tool description of `exo_toolbox` alone did not reach the default model:
 * in the measured runs it opened a missing domain once in fifteen cases, and
 * otherwise answered "there is no picture" or "nothing is pending" without
 * looking, or reached for a tool that does something else (fifteen renames
 * with an unchanged title instead of one archive call, 2026-10-23). So the
 * run is told in its prompt what is missing by name, and the two rules that
 * those failures broke.
 *
 * `closed` is what `exo_toolbox` could still open for this run: the agent
 * profile has already taken out what it forbids, so the list never names a
 * domain the next call would refuse.
 */
export function toolOfferNote(input: {
  offered: readonly ToolDomain[];
  closed: readonly ToolDomain[];
}): string {
  if (input.closed.length === 0) {
    return ['## Werkzeuge dieses Laufs', '', CAPABILITY_QUESTION_RULE].join('\n');
  }
  return [
    '## Werkzeugangebot dieses Laufs',
    '',
    `Dir liegen zu Beginn nur die Werkzeuge dieser Bereiche vor: ${input.offered.join(', ')}.`,
    'Diese Bereiche gibt es außerdem. Sie sind nicht angeboten, aber mit einem Aufruf von ' +
      'exo_toolbox (domain: <Bereich>) ab dem nächsten Schritt verfügbar:',
    ...input.closed.map((domain) => `- ${domain}: ${domainLabel(domain)}`),
    '',
    'Vier Regeln dazu:',
    '- Brauchst du eine Fähigkeit, für die dir kein passendes Werkzeug vorliegt (zum Beispiel ' +
      'archivieren, löschen, ein Bild ansehen, einen Vorschlag prüfen), schalte zuerst ihren ' +
      'Bereich mit exo_toolbox frei. Weiche nie auf ein Werkzeug aus, das etwas anderes tut, ' +
      'und wiederhole keinen Aufruf, der nichts verändert hat.',
    '- Behaupte nie, etwas fehle, sei leer oder existiere nicht (kein Bild, nichts offen, keine ' +
      'Einträge), bevor du es mit einem Werkzeug nachgesehen hast. Fehlt dir das Werkzeug zum ' +
      'Nachsehen, schalte seinen Bereich frei und sieh dann nach.',
    // Issue #216: told by exo_workflow_list that there are no workflows, a
    // run searched pages, chats and tasks in new words until the limit ended
    // it without an answer. The list that owns a thing is the answer to it.
    '- Hat das Werkzeug, das für das Gesuchte zuständig ist, nachgesehen und es nicht ' +
      'gefunden (eine leere Liste, kein Eintrag dieses Namens), ist das deine Antwort: sag, dass ' +
      'es das hier nicht gibt, und nenne, wo du nachgesehen hast. Durchsuch dann nicht andere ' +
      'Bereiche mit immer neuen Suchbegriffen; frag höchstens einmal nach, ob etwas anderes ' +
      'gemeint ist.',
    CAPABILITY_QUESTION_RULE,
  ].join('\n');
}
