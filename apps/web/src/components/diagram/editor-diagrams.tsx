'use client';

import { type Editor, useEditorState } from '@tiptap/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import {
  type PlacedDiagram,
  placedDiagrams,
  reportDiagram,
  toggleDiagramSource,
} from './diagram-decorations';
import { DiagramFigure } from './diagram-figure';
import { useDiagram } from './use-diagram';

/** Fills the places `DiagramDecorations` keeps in an editor with the pictures. */
export function EditorDiagrams({ editor }: { editor: Editor }) {
  const placed = useEditorState({
    editor,
    selector: ({ editor: instance }) => placedDiagrams(instance.state),
    equalityFn: Object.is,
  });
  return placed.map((diagram) =>
    createPortal(<EditorDiagram editor={editor} diagram={diagram} />, diagram.host, diagram.key),
  );
}

function EditorDiagram({ editor, diagram }: { editor: Editor; diagram: PlacedDiagram }) {
  const { key, language, source, sourceShown } = diagram;
  const state = useDiagram(language, source);
  const drawn = state.drawing !== null && state.error === null;
  React.useEffect(() => {
    if (!editor.isDestroyed) reportDiagram(editor.view, key, drawn);
  }, [drawn, editor, key]);
  return (
    <DiagramFigure
      state={state}
      sourceShown={sourceShown}
      onToggleSource={() => toggleDiagramSource(editor.view, key)}
    />
  );
}
