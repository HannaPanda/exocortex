'use client';

import { BoldIcon, ItalicIcon, LinkIcon } from 'lucide-react';

import { type DatabaseOptionColor } from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Avatar,
  AvatarFallback,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ExocortexLogo,
  ExocortexWordmark,
  Input,
  Leader,
  Progress,
  Readout,
  ScrollArea,
  SectionRule,
  Separator,
  Skeleton,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Toggle,
  Toolbar,
  ToolbarButton,
  ToolbarInput,
  ToolbarSeparator,
  TruncatedText,
} from '@exocortex/ui';

import { entryBoxClass, entryStripeClass } from '@/components/database/calendar/entry-link';
import { OPTION_COLORS, optionBadgeClass } from '@/components/database/property-types';

import { DsNarrowFrame } from '../narrow/narrow-frame';
import { NARROW_PROBE_TITLES } from '../narrow/probes';
import { DsExample, DsSection, DsState, DsStates } from '../showcase';

/** Tables, feedback, the instrument marks and the smaller building blocks. */

const MEMBERS = [
  { name: 'Johanna', role: 'Verwaltung', since: '05.08.2026', selected: false },
  { name: 'Stefan', role: 'Mitarbeit', since: '12.08.2026', selected: true },
  { name: 'Agenten-Gedächtnis', role: 'Nur lesen', since: '12.08.2026', selected: false },
];

/** One value per option colour, as a status column would carry them. */
const OPTION_EXAMPLES: Record<DatabaseOptionColor, string> = {
  gray: 'Offen',
  brown: 'Geparkt',
  orange: 'In Arbeit',
  yellow: 'Wartet',
  green: 'Erledigt',
  blue: 'Geplant',
  purple: 'Idee',
  pink: 'Wichtig',
  red: 'Blockiert',
};

export function TablesSection() {
  return (
    <DsSection
      id="tabellen"
      title="Tabellen"
      lead="Jede Kopfzelle sagt, was sie überschreibt (scope). Zellen brechen nicht um. Unter 640 px wird eine Tabelle von Einträgen zur Liste: Name und Aktion in der ersten Zeile, die übrigen Spalten mit ihrer Überschrift darunter (P12). Nur ein Raster, dessen Spalten der Inhalt sind, scrollt seitwärts: die Datenbank und eine Tabelle in einer KI-Antwort."
    >
      <DsExample
        id="tabelle"
        title="Tabelle mit Aktionen"
        source="packages/ui/src/components/ui/table.tsx"
        note="Die Aktionsspalte hat eine nur für Screenreader sichtbare Überschrift. Die mittlere Zeile zeigt den Auswahlzustand. narrow=list, cell und label legen fest, was auf dem Telefon wohin rückt; das Fenster schmaler ziehen zeigt es."
      >
        <Table narrow="list">
          <TableCaption>Mitglieder des Arbeitsbereichs</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Rolle</TableHead>
              <TableHead>Dabei seit</TableHead>
              <TableHead>
                <span className="sr-only">Aktionen</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {MEMBERS.map((member) => (
              <TableRow key={member.name} data-state={member.selected ? 'selected' : undefined}>
                <TableCell cell="title" className="font-medium">
                  {member.name}
                </TableCell>
                <TableCell label="Rolle">{member.role}</TableCell>
                <TableCell label="Dabei seit" className="exocortex-numeric">
                  {member.since}
                </TableCell>
                <TableCell cell="actions" className="text-right">
                  <Button variant="ghost" size="sm">
                    Entfernen
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </DsExample>

      <DsExample
        id="tabelle-schmal"
        title="Auf dem Telefon"
        source="packages/ui/src/styles.css (table[data-narrow='list'])"
        note="In einem eigenen Fenster von 390 px, damit der Umbruch greift. Die Kopfzeile fällt weg, weil jede Zeile ihre Überschriften selbst trägt; die Aktion bleibt ohne Seitwärtsscrollen neben dem Namen."
        stageClassName="flex justify-center p-2 sm:p-3"
      >
        <DsNarrowFrame
          probe="tabelle-liste"
          title={NARROW_PROBE_TITLES['tabelle-liste']}
          height={440}
        />
      </DsExample>
    </DsSection>
  );
}

export function FeedbackSection() {
  return (
    <DsSection
      id="rueckmeldung"
      title="Rückmeldung"
      lead="Status trägt immer ein Wort oder ein Icon, nie nur eine Farbe. Warnung, Erfolg und Hinweis haben Tokens, aber noch keine Variante in den Komponenten (Inventar, Lücke 3)."
    >
      <DsExample
        id="hinweis"
        title="Hinweisbox"
        source="packages/ui/src/components/ui/alert.tsx"
        note="Jede Variante trägt role=alert, auch eine Erfolgsmeldung."
      >
        <div className="flex max-w-lg flex-col gap-3">
          <Alert>
            <AlertTitle>Gespeichert</AlertTitle>
            <AlertDescription>Die Einstellungen gelten ab dem nächsten Lauf.</AlertDescription>
          </Alert>
          <Alert variant="destructive">
            <AlertDescription>
              Speichern fehlgeschlagen. Die Verbindung zum Server ist unterbrochen.
            </AlertDescription>
          </Alert>
        </div>
      </DsExample>

      <DsExample id="marke" title="Marken" source="packages/ui/src/components/ui/badge.tsx">
        <DsStates>
          <DsState label="default">
            <Badge>Neu</Badge>
          </DsState>
          <DsState label="secondary">
            <Badge variant="secondary">Entwurf</Badge>
          </DsState>
          <DsState label="outline">
            <Badge variant="outline">Geteilt</Badge>
          </DsState>
          <DsState label="muted">
            <Badge variant="muted">Im Papierkorb</Badge>
          </DsState>
          <DsState label="destructive">
            <Badge variant="destructive">Fehlgeschlagen</Badge>
          </DsState>
        </DsStates>
      </DsExample>

      <DsExample
        id="auswahlwerte"
        title="Auswahlwerte einer Datenbank"
        source="apps/web/src/components/database/property-types.ts"
      >
        <div className="flex max-w-measure flex-col gap-3">
          <div className="flex flex-wrap gap-1.5">
            {OPTION_COLORS.map((color) => (
              <Badge key={color} variant="outline" className={optionBadgeClass(color)}>
                {OPTION_EXAMPLES[color]}
              </Badge>
            ))}
          </div>
          <p className="text-meta text-muted-foreground">
            Kräftige Fläche, helle Schrift: die Farbe sagt auf einen Blick, welcher Wert es ist, und
            jede Beschriftung hält mindestens 5,2:1 (Issue #334). Dieselbe Marke steht in der
            Tabelle, auf der Tafel, in der Seitenleiste einer Zeile und im Spaltenmenü.
          </p>
        </div>
      </DsExample>

      <DsExample
        id="kalendereintraege"
        title="Kalendereinträge"
        source="apps/web/src/components/database/calendar/entry-link.tsx"
        note="Issue #408. Ein Streifen links und ein Spalt darunter trennen Blöcke, die aneinanderstoßen; eine Farbspalte färbt Streifen und Fläche."
      >
        <div className="flex flex-wrap items-start gap-6">
          <DsState label="ohne Farbspalte">
            <div className="flex w-40 flex-col">
              {[
                ['09:00', 'Arbeit', 'h-16'],
                ['12:30', 'Pause', 'h-8'],
                ['13:00', 'Arbeit', 'h-12'],
              ].map(([time, title, height]) => (
                <div key={time} className={`px-px pb-0.5 ${height}`}>
                  <span
                    className={`block h-full rounded-sm px-1 py-0.5 text-micro leading-tight ${entryBoxClass(null)}`}
                  >
                    <span className="mr-1 text-muted-foreground tabular-nums">{time}</span>
                    {title}
                  </span>
                </div>
              ))}
            </div>
          </DsState>
          <DsState label="nach Auswahlspalte">
            <div className="grid w-80 grid-cols-3 gap-1">
              {OPTION_COLORS.map((color) => (
                <span
                  key={color}
                  className={`truncate rounded-sm px-1 py-0.5 text-micro ${entryBoxClass(color)}`}
                >
                  <span className="mr-1 tabular-nums">10:00</span>
                  {OPTION_EXAMPLES[color]}
                </span>
              ))}
            </div>
          </DsState>
          <DsState label="Liste">
            <ul className="flex w-40 flex-col gap-1.5 text-sm">
              <li className={entryStripeClass('blue')}>{OPTION_EXAMPLES.blue}</li>
              <li className={entryStripeClass('green')}>{OPTION_EXAMPLES.green}</li>
              <li className={entryStripeClass(null)}>Ohne Wert</li>
            </ul>
          </DsState>
        </div>
      </DsExample>

      <DsExample
        id="fortschritt"
        title="Fortschritt und Skelett"
        source="packages/ui/src/components/ui/progress.tsx, skeleton.tsx"
      >
        <div className="flex max-w-sm flex-col gap-4">
          <Progress value={12} label="Materialisierung" />
          <Progress value={64} label="PDF wird gerendert" />
          <Progress value={100} label="Suchindex" />
          <div className="flex flex-col gap-2" aria-hidden>
            <Skeleton className="h-6 w-full" />
            <Skeleton className="h-6 w-2/3" />
          </div>
        </div>
      </DsExample>
    </DsSection>
  );
}

export function InstrumentSection() {
  return (
    <DsSection
      id="instrument"
      title="Instrumentmarken"
      lead="Das eigene Vokabular der Anwendung: eine Abschnittsmarke statt einer Kartenüberschrift, eine Leitlinie statt einer Kachel. Beide in signal-line, der Unterschied ist die Masse."
    >
      <DsExample
        id="abschnittsmarke"
        title="Abschnittsmarke"
        source="packages/ui/src/components/instrument.tsx"
        note="Mit Zähler (nie null) und mit Aktion."
      >
        <div className="flex max-w-sm flex-col gap-4">
          <SectionRule>Zuletzt bearbeitet</SectionRule>
          <SectionRule trailing={12}>Offene Enden</SectionRule>
          <SectionRule
            action={
              <Button variant="ghost" size="sm">
                Einladen
              </Button>
            }
          >
            Mitglieder
          </SectionRule>
        </div>
      </DsExample>

      <DsExample
        id="messwerte"
        title="Messwerte"
        note="Readout ist die Zeile, für die Leader gezeichnet wurde. tone=live markiert, was gerade passiert, statt was gespeichert ist."
      >
        <div className="flex max-w-sm flex-col gap-4">
          <SectionRule>Betrieb</SectionRule>
          <Readout label="Nutzer" value="4" />
          <Readout label="Seiten" value="1.284" note="davon 38 im Papierkorb" />
          <Readout label="KI-Läufe (24 h)" value="17" tone="live" />
          <span className="flex items-baseline gap-2 text-sm">
            <span>Eigene Zeile mit Leader</span>
            <Leader />
            <span className="exocortex-numeric">3,2 GB</span>
          </span>
        </div>
      </DsExample>
    </DsSection>
  );
}

export function MiscSection() {
  return (
    <DsSection
      id="weitere"
      title="Weitere Bausteine"
      lead="Werkzeugleiste, Avatar, Karte, Trenner, Scrollbereich, gekürzter Text und das Logo."
    >
      <DsExample
        id="werkzeugleiste"
        title="Werkzeugleiste"
        source="packages/ui/src/components/ui/toolbar.tsx"
        note="Ein Tabstopp für die ganze Leiste, die Pfeiltasten wandern darin. Ein Textfeld darin (ToolbarInput, etwa die Bildunterschrift im Bildmenü) gibt die Pfeiltasten erst an seinen Enden an die Leiste ab."
        stageClassName="flex"
      >
        <Toolbar aria-label="Formatierung">
          <ToolbarButton render={<Toggle aria-label="Fett" size="sm" />}>
            <BoldIcon />
          </ToolbarButton>
          <ToolbarButton render={<Toggle aria-label="Kursiv" size="sm" />}>
            <ItalicIcon />
          </ToolbarButton>
          <ToolbarSeparator />
          <ToolbarButton render={<Button variant="ghost" size="sm" />}>
            <LinkIcon />
            Link
          </ToolbarButton>
          <ToolbarSeparator />
          <ToolbarInput
            render={
              <Input
                aria-label="Bildunterschrift"
                placeholder="Bildunterschrift"
                className="h-7 w-44"
              />
            }
          />
        </Toolbar>
      </DsExample>

      <DsExample
        id="avatar"
        title="Avatar"
        source="packages/ui/src/components/ui/avatar.tsx"
        note="Der Baustein allein, mit Initialen. Eingefärbt mit der Präsenzfarbe wird er in shell/presence-avatars.tsx."
      >
        <div className="flex gap-2">
          {['JO', 'ST', 'AG'].map((initials) => (
            <Avatar key={initials}>
              <AvatarFallback>{initials}</AvatarFallback>
            </Avatar>
          ))}
        </div>
      </DsExample>

      <DsExample
        id="karte"
        title="Karte"
        source="packages/ui/src/components/ui/card.tsx"
        note="Nur für wirklich abtrennbare Blöcke: die Anmeldung und die Einrichtungsrezepte. Nie verschachtelt, nie als Listenzeile."
      >
        <Card className="max-w-sm">
          <CardHeader>
            <CardTitle>Anmelden</CardTitle>
            <CardDescription>Mit der Adresse, zu der die Einladung kam.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button className="w-full">Weiter</Button>
          </CardContent>
        </Card>
      </DsExample>

      <DsExample
        id="trenner-scroll"
        title="Trenner und Scrollbereich"
        source="packages/ui/src/components/ui/separator.tsx, scroll-area.tsx"
      >
        <div className="flex max-w-sm flex-col gap-3">
          <span className="text-sm">Oben</span>
          <Separator />
          <ScrollArea className="h-32 rounded-md border border-border">
            <ul className="flex flex-col p-3 text-sm">
              {Array.from({ length: 12 }, (_, index) => (
                <li key={index} className="py-1">
                  Eintrag {index + 1}
                </li>
              ))}
            </ul>
          </ScrollArea>
        </div>
      </DsExample>

      <DsExample
        id="gekuerzt"
        title="Gekürzter Text"
        source="packages/ui/src/components/truncated-text.tsx"
        note="Der Tooltip erscheint nur, wenn wirklich gekürzt wurde, und als einziger auch auf Touch."
      >
        <div className="w-48 text-sm">
          <TruncatedText text="Protokoll der Arbeitsgruppe Infrastruktur vom 24. September" />
        </div>
      </DsExample>

      <DsExample
        id="logo"
        title="Logo"
        source="packages/ui/src/components/logo.tsx"
        note="Die Wortmarke steht einmal pro Bildschirm oben links, das Zeichen allein nur, wo kein Name passt. Die eine erlaubte feste Farbe."
      >
        <div className="flex flex-wrap items-center gap-8">
          <ExocortexWordmark className="h-7" />
          <ExocortexLogo className="size-10" />
        </div>
      </DsExample>
    </DsSection>
  );
}
