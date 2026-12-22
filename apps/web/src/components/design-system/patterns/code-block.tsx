'use client';

import * as React from 'react';

import { highlightCode, type HighlightNode } from '@exocortex/editor';

import { DiagramFigure } from '@/components/diagram/diagram-figure';
import { useDiagram } from '@/components/diagram/use-diagram';

import { DsExample, DsSection } from '../showcase';

/**
 * A code block's syntax colours (issue #317), drawn with the editor's own
 * grammar registry (`highlightCode`) and the product's classes, without an
 * editor. Each example is one grammar; together they show every role of the
 * `--syntax-*` tokens at least once, so a changed token is a changed picture.
 */

function renderNodes(nodes: readonly HighlightNode[], prefix: string): React.ReactNode {
  return nodes.map((node, index) => {
    const key = `${prefix}-${String(index)}`;
    if (node.type === 'text') return <React.Fragment key={key}>{node.value ?? ''}</React.Fragment>;
    return (
      <span key={key} className={node.className?.join(' ')}>
        {renderNodes(node.children ?? [], key)}
      </span>
    );
  });
}

function Code({ language, code }: { language: string; code: string }) {
  const nodes = React.useMemo(() => highlightCode(code, language), [code, language]);
  return (
    <div className="exocortex-editor max-w-measure">
      {/* Focusable, because a line wider than the block scrolls it sideways, and
          a keyboard has to be able to do that too. */}
      <pre translate="no" tabIndex={0} className="my-0">
        <code className={language.length > 0 ? `language-${language}` : undefined}>
          {renderNodes(nodes, language)}
        </code>
      </pre>
    </div>
  );
}

const SESSION = `user@host:~$ rsync -av --progress src/ dst/
sending incremental file list
notizen.md

sent 27 bytes  received 75 bytes  40.80 bytes/sec
host:~/scripts # head -1 /usr/local/bin/rrsync
#!/usr/bin/env python3`;

const SCRIPT = `#!/usr/bin/env bash
# Sichert das Archiv, wenn es existiert
ZIEL="$HOME/sicherung"
if [ -f archiv.tar ]; then
  cp -v archiv.tar "$ZIEL/" && echo "fertig: 3 Dateien"
fi`;

const TYPESCRIPT = `interface Sicherung {
  ziel: string;
  versuche: number;
}

export function sichern(ziel: string): Sicherung {
  // Drei Versuche, dann aufgeben
  return { ziel, versuche: 3 };
}`;

const DIFF = `@@ -1,3 +1,3 @@
 ziel: /srv/sicherung
-versuche: 2
+versuche: 3`;

const DIAGRAM = `flowchart LR
  accTitle: Weg eines Antrags
  A[Antrag] --> B{Geprüft?}
  B -->|ja| C[Fertig]
  B -->|nein| A
  subgraph Archiv
    C --> D[(Ablage)]
  end`;

const PIE = `pie title Stunden
  "Code" : 30
  "Doku" : 12
  "Test" : 8`;

const FIGURE = JSON.stringify({
  root: 'p',
  state: { an: true, schwelle: 0.4, schritt: 1 },
  elements: {
    p: {
      type: 'Panel',
      props: { title: 'Neuron' },
      children: ['an', 'schwelle', 'schritt', 'bild', 'text'],
    },
    an: { type: 'Toggle', props: { label: 'Eingang', value: { $bindState: '/an' } } },
    schwelle: {
      type: 'Slider',
      props: { label: 'Schwelle', min: 0, max: 1, step: 0.1, value: { $bindState: '/schwelle' } },
    },
    schritt: {
      type: 'Player',
      props: { label: 'Weiter', steps: 3, value: { $bindState: '/schritt' } },
    },
    bild: {
      type: 'Drawing',
      props: { width: 360, height: 90 },
      children: ['linie', 'ein', 'neuron', 'balken', 'name'],
    },
    linie: {
      type: 'Line',
      props: {
        x1: 30,
        y1: 45,
        x2: 170,
        y2: 45,
        width: { $expr: 'if(prop("an"), 4, 1)' },
        tone: { $expr: 'if(prop("an"), "active", "idle")' },
      },
    },
    ein: { type: 'Circle', props: { x: 30, y: 45, r: 12, tone: 'idle' } },
    neuron: {
      type: 'Circle',
      props: {
        x: 190,
        y: 45,
        r: 24,
        tone: { $expr: 'if(prop("an") and prop("schwelle") <= 0.5, "active", "idle")' },
      },
    },
    balken: {
      type: 'Rect',
      props: { x: 240, y: 35, width: { $expr: '20 + prop("schritt") * 40' }, height: 20 },
    },
    name: { type: 'Label', props: { x: 30, y: 72, text: 'Eingang' } },
    text: {
      type: 'Text',
      props: { text: { $expr: 'concat("Summe: ", if(prop("an"), 0.5, 0))' } },
    },
  },
});

function Diagram({ source, language = 'mermaid' }: { source: string; language?: string }) {
  const [sourceShown, setSourceShown] = React.useState(false);
  return (
    <div className="flex max-w-measure flex-col gap-2 rounded-md bg-sunken p-3">
      <DiagramFigure
        state={useDiagram(language, source)}
        sourceShown={sourceShown}
        onToggleSource={() => setSourceShown(!sourceShown)}
      />
      {sourceShown ? <Code language={language} code={source} /> : null}
    </div>
  );
}

export function CodeBlockPattern() {
  return (
    <DsSection
      id="codeblock"
      title="Codeblock"
      lead="Die Grammatik färbt acht Rollen mit den Syntaxfarben. Sie unterscheiden sich in Helligkeit, Blau gegen Orange und im Schnitt (kursive Kommentare, halbfette Schlüsselwörter), damit sie auch bei Rot-Grün-Schwäche auseinanderzuhalten sind. Ein Block ohne Sprache bleibt ungefärbt, statt eine zu raten."
    >
      <DsExample
        id="codeblock-terminal"
        title="Terminal-Sitzung"
        source="packages/editor/src/code-grammars.ts"
        note="Eine Zeile mit Prompt ist ein Befehl und wird als Bash gelesen, jede andere ist Ausgabe und bleibt, wie sie gedruckt wurde."
      >
        <Code language="console" code={SESSION} />
      </DsExample>

      <DsExample
        id="codeblock-shell"
        title="Shell"
        note="Befehle blau, Optionen und Variablen hell, Pfade und Zeichenketten orange, Kommentare gedämpft und kursiv, Schlüsselwörter halbfett. Steht in einem Shell-Block eine Zeile mit einem eindeutigen Prompt (user@host:~$), wird er wie eine Terminal-Sitzung gelesen; die gespeicherte Sprache bleibt."
      >
        <Code language="bash" code={SCRIPT} />
      </DsExample>

      <DsExample id="codeblock-typescript" title="TypeScript">
        <Code language="typescript" code={TYPESCRIPT} />
      </DsExample>

      <DsExample
        id="codeblock-diff"
        title="Diff"
        note="Hinzugefügt blau, entfernt orange. Das Plus und das Minus vor jeder Zeile sagen es auch ohne Farbe."
      >
        <Code language="diff" code={DIFF} />
      </DsExample>

      <DsExample
        id="codeblock-diagramm"
        title="Diagramm"
        source="apps/web/src/components/diagram/diagram-figure.tsx"
        note="Die Sprache Mermaid wird gezeichnet statt gefärbt. Die Farben kommen aus den Tokens: Kästen wie Karten, Linien gedämpft, Reihen aus den Syntaxfarben."
      >
        <div className="flex flex-col gap-3">
          <Diagram source={DIAGRAM} />
          <Diagram source={PIE} />
        </div>
      </DsExample>

      <DsExample
        id="codeblock-figur"
        title="Interaktive Figur"
        source="apps/web/src/components/diagram/interactive-figure.tsx"
        note="Die Sprache „figure“ ist eine geprüfte Definition aus festen Bausteinen. „active“ ist die Akzentfarbe, „idle“ die Karte mit gedämpftem Rand. Was jemand einstellt, bleibt im Browser."
      >
        <Diagram language="figure" source={FIGURE} />
      </DsExample>

      <DsExample
        id="codeblock-ohne"
        title="Ohne Hervorhebung"
        note="Keine Sprache heißt keine Farbe. Programmausgabe ist kein Code, und eine geratene Sprache färbt Wörter wie „list“ oder „is“."
      >
        <Code
          language=""
          code={'receiving incremental file list\ntotal size is 2,044,808  speedup is 20,047.14'}
        />
      </DsExample>
    </DsSection>
  );
}
