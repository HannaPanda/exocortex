import { describe, expect, it } from 'vitest';

import { toolSchemaChars, toolsFor } from './catalog.js';
import {
  ALWAYS_OFFERED_DOMAINS,
  OPENABLE_DOMAINS,
  openedDomain,
  selectToolDomains,
  toolOfferNote,
  withCompanionDomains,
} from './domains.js';

/**
 * Which part of the catalogue a task hears about (issue #121, ADR-060).
 *
 * The property under test is not "the right domains" -- keywords cannot
 * promise that, which is why `exo_toolbox` exists. It is that the selection is
 * deterministic, that it never drops the two domains an everyday task needs,
 * and that what comes out is actually smaller.
 */
describe('selectToolDomains', () => {
  it('always offers the domains an everyday task cannot work without', () => {
    expect(selectToolDomains({ text: '' })).toEqual([...ALWAYS_OFFERED_DOMAINS]);
    expect(selectToolDomains({ text: 'Fass dich kurz.' })).toEqual([...ALWAYS_OFFERED_DOMAINS]);
  });

  it('adds the domain a task names, in German and in a compound', () => {
    expect(selectToolDomains({ text: 'Leg in der Datenbank ToDos eine Zeile an.' })).toContain(
      'databases',
    );
    // The reason the keywords are substrings rather than words: nobody writes
    // "Datenbank Ansicht".
    expect(selectToolDomains({ text: 'Sortier die Datenbankansicht neu.' })).toContain('databases');
    expect(selectToolDomains({ text: 'Bau das LaTeX-Projekt neu.' })).toContain('projects');
    expect(selectToolDomains({ text: 'Archiviere die Seite.' })).toContain('lifecycle');
  });

  it('offers lifecycle when a task asks to remove or clear away pages (2026-10-23)', () => {
    for (const text of [
      'die leeren Sachen kannst du erstmal entfernen',
      'Räum die alten Entwürfe weg, bitte wegräumen.',
      'Die Seite Alte Wohnung brauch ich nicht mehr, weg damit.',
      'Kannst du hier mal aufräumen?',
      'Remove the empty pages.',
    ]) {
      expect(selectToolDomains({ text })).toContain('lifecycle');
    }
  });

  it('offers the picture tools when a task asks about a picture and names no file', () => {
    expect(selectToolDomains({ text: 'beschreib das erste Bild auf dieser Seite' })).toContain(
      'attachments',
    );
    expect(selectToolDomains({ text: 'Was zeigt der Screenshot?' })).toContain('attachments');
  });

  it('takes a domain the words cannot say, because the context already knows it', () => {
    // An open database view: the page on screen is a database, and waiting for
    // somebody to write the word would cost the run a turn.
    const domains = selectToolDomains({ text: 'Was steht hier drin?', required: ['databases'] });
    expect(domains).toContain('databases');
  });

  it('tells the entries of a database from how it is built, and offers the entries with it (#401)', () => {
    const entries = selectToolDomains({ text: 'Trag in der Datenbank Filme Dune ein.' });
    expect(entries).toContain('databases');
    expect(entries).not.toContain('databaseStructure');
    // Building one needs the schema read that lives with the entries.
    expect(selectToolDomains({ text: 'Füg eine Spalte für die Priorität hinzu.' })).toEqual(
      expect.arrayContaining(['databases', 'databaseStructure']),
    );
    expect(selectToolDomains({ text: 'Gleich meinen Kalender ab.' })).toContain('calendars');
    // The appointments are rows of the mirrored databases.
    expect(selectToolDomains({ text: 'Welche Termine habe ich morgen?' })).toEqual(
      expect.arrayContaining(['databases', 'calendars']),
    );
  });

  it('answers in one fixed order, so two runs of the same task are comparable', () => {
    const first = selectToolDomains({ text: 'Datenbank und LaTeX-Projekt.' });
    const second = selectToolDomains({ text: 'LaTeX-Projekt und Datenbank.' });
    expect(first).toEqual(second);
  });

  it('cuts the tool list and its schema to a fraction of the catalogue', () => {
    // The measurement issue #121 exists for. Not a fixed number -- the
    // catalogue grows -- but the shape of the win has to survive a refactor.
    const everything = toolsFor('ai');
    const pageTask = toolsFor('ai', {
      domains: selectToolDomains({
        text: 'Verschiebe den Abschnitt „Standort Halle 4“ auf eine eigene Unterseite.',
      }),
    });

    expect(pageTask.length).toBeLessThan(everything.length / 3);
    expect(toolSchemaChars(pageTask)).toBeLessThan(toolSchemaChars(everything) / 3);
    // And it is still a working agent: read, write, and the way back.
    const names = pageTask.map((tool) => tool.name);
    expect(names).toContain('exo_page_read');
    expect(names).toContain('exo_page_extract_section');
    expect(names).toContain('exo_toolbox');
  });
});

describe('openedDomain', () => {
  it('reads the domain out of a toolbox call', () => {
    expect(openedDomain(JSON.stringify({ domain: 'databases' }))).toBe('databases');
  });

  it('answers null for anything that is not one', () => {
    expect(openedDomain(JSON.stringify({ domain: 'erfundenes' }))).toBeNull();
    expect(openedDomain(JSON.stringify({}))).toBeNull();
    expect(openedDomain('kein json')).toBeNull();
  });
});

/**
 * The prompt note on what a run was not offered (issue #206). The default
 * model did not open a domain on the toolbox's description alone, so the note
 * names each missing one and the rule it broke.
 */
describe('toolOfferNote', () => {
  it('names every closed domain with its label and the way to open it', () => {
    const note = toolOfferNote({
      offered: ['core', 'pages'],
      closed: ['lifecycle', 'attachments'],
    });

    expect(note).toContain('core, pages');
    expect(note).toContain('- lifecycle: Archivieren');
    expect(note).toContain('- attachments: ');
    expect(note).toContain('exo_toolbox (domain: <Bereich>)');
    expect(note).toContain('bevor du es mit einem Werkzeug nachgesehen hast');
    expect(note).toContain('ist das deine Antwort');
  });

  it('says how to answer a question about what the tools can do, offer or not (issue #393)', () => {
    const open = toolOfferNote({ offered: [...OPENABLE_DOMAINS], closed: [] });
    expect(open).not.toContain('exo_toolbox (domain: <Bereich>)');
    expect(open).toContain('Beantworte so eine Frage lesend');
    expect(open).toContain('ist dagegen ein Auftrag');
    expect(toolOfferNote({ offered: ['core'], closed: ['databases'] })).toContain(
      'Maßgeblich sind die Beschreibungen und Eingabeschemata',
    );
  });

  it('never offers external, which the toolbox cannot open', () => {
    expect(OPENABLE_DOMAINS).not.toContain('external');
  });
});

describe('withCompanionDomains (issue #401)', () => {
  it('adds the entries to the structure of a database and to the calendar, and nothing to anything else', () => {
    expect(withCompanionDomains(['databaseStructure'])).toEqual(['databases', 'databaseStructure']);
    expect(withCompanionDomains(['calendars'])).toEqual(['databases', 'calendars']);
    expect(withCompanionDomains(['databases', 'web'])).toEqual(['databases', 'web']);
  });

  it('keeps every database tool in one of the three database domains', () => {
    const domainsOf = new Set(
      toolsFor('mcp')
        .filter((tool) => /^exo_(database|calendar)_/u.test(tool.name))
        .map((tool) => tool.domain),
    );
    expect([...domainsOf].sort()).toEqual(['calendars', 'databaseStructure', 'databases']);
    const entries = toolsFor('mcp', { domains: ['databases'] }).map((tool) => tool.name);
    expect(entries).toContain('exo_database_schema');
    expect(entries).toContain('exo_database_query');
    expect(entries).not.toContain('exo_database_create');
  });
});
