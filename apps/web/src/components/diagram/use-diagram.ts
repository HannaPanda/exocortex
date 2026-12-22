'use client';

import * as React from 'react';

import { checkFigure, type FigureCheck, isFigureLanguage } from '@exocortex/contracts';
import { DiagramError, isDiagramLanguage, renderDiagram } from '@exocortex/editor';

import { diagramColors } from './diagram-colors';

export interface DiagramImage {
  kind: 'image';
  src: string;
  width: number;
  height: number;
  title: string | null;
}

/** A checked definition, drawn by `InteractiveFigure`. */
export interface DrawnFigure extends Extract<FigureCheck, { ok: true }> {
  kind: 'figure';
}

export type Drawing = DiagramImage | DrawnFigure;

export interface DiagramState {
  /** The last drawing that worked; it stays while a later source does not. */
  drawing: Drawing | null;
  /** Why the source as it is now cannot be drawn. */
  error: {
    reason: DiagramError['reason'];
    line: number | null;
    /** The place in a figure's definition, `elements.a.props.text`. */
    path: string | null;
    message: string;
  } | null;
}

/** How long a source has to stand still before it is drawn, so typing never waits on it. */
const SETTLE_MS = 300;
/** A half-written source is no mistake yet: only one left alone is called one. */
const COMPLAIN_MS = 1000;
/** Whether a code block's text is drawn instead of coloured. */
export function isDrawnLanguage(language: unknown): language is string {
  return isDiagramLanguage(language) || isFigureLanguage(language);
}

/** Drawings of this visit, so a chat scrolled back or a page reopened draws nothing twice. */
const drawn = new Map<string, Drawing>();
const MAX_KEPT = 60;

class FigureError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
  }
}

async function draw(language: string, source: string): Promise<Drawing> {
  if (isDiagramLanguage(language)) return drawImage(source);
  const checked = checkFigure(source);
  if (!checked.ok) throw new FigureError(checked.problem.path, checked.problem.message);
  return { kind: 'figure', ...checked };
}

async function drawImage(source: string): Promise<DiagramImage> {
  const { svg, width, height, title } = await renderDiagram(source, diagramColors());
  return {
    kind: 'image',
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    width,
    height,
    title,
  };
}

function keep(key: string, drawing: Drawing): void {
  drawn.set(key, drawing);
  const oldest = drawn.keys().next().value;
  if (drawn.size > MAX_KEPT && oldest !== undefined) drawn.delete(oldest);
}

function errorOf(reason: unknown): NonNullable<DiagramState['error']> {
  if (reason instanceof DiagramError) {
    return { reason: reason.reason, line: reason.line, path: null, message: reason.message };
  }
  const path = reason instanceof FigureError ? reason.path : null;
  const message = reason instanceof FigureError ? reason.message : '';
  return { reason: 'invalid', line: null, path, message };
}

/** What a code block's text draws, in a language `isDrawnLanguage` knows, once it has settled. */
export function useDiagram(language: string, source: string): DiagramState {
  const key = `${language.trim().toLowerCase()}\n${source}`;
  const [state, setState] = React.useState<DiagramState>(() => ({
    drawing: drawn.get(key) ?? null,
    error: null,
  }));
  const first = React.useRef(true);
  React.useEffect(() => {
    let current = true;
    let complaint: number | undefined;
    const run = (): void => {
      if (source.trim() === '') {
        setState({ drawing: null, error: null });
        return;
      }
      const known = drawn.get(key);
      (known === undefined ? draw(language, source) : Promise.resolve(known)).then(
        (drawing) => {
          keep(key, drawing);
          if (current) setState({ drawing, error: null });
        },
        (reason: unknown) => {
          if (!current) return;
          const error = errorOf(reason);
          const complain = (): void => setState((previous) => ({ ...previous, error }));
          if (changing) complaint = window.setTimeout(complain, COMPLAIN_MS);
          else complain();
        },
      );
    };
    // A page just opened draws at once; only a changing source waits.
    const changing = !first.current;
    const timer = window.setTimeout(run, changing ? SETTLE_MS : 0);
    first.current = false;
    return () => {
      current = false;
      window.clearTimeout(timer);
      window.clearTimeout(complaint);
    };
  }, [key, language, source]);
  return state;
}
