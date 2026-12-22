'use client';

import * as React from 'react';

import { DiagramError, renderDiagram } from '@exocortex/editor';

import { diagramColors } from './diagram-colors';

export interface DiagramImage {
  src: string;
  width: number;
  height: number;
  title: string | null;
}

export interface DiagramState {
  /** The last drawing that worked; it stays while a later source does not. */
  image: DiagramImage | null;
  /** Why the source as it is now cannot be drawn. */
  error: { reason: DiagramError['reason']; line: number | null; message: string } | null;
}

/** How long a source has to stand still before it is drawn, so typing never waits on it. */
const SETTLE_MS = 300;
/** A half-written source is no mistake yet: only one left alone is called one. */
const COMPLAIN_MS = 1000;
/** Drawings of this visit, so a chat scrolled back or a page reopened draws nothing twice. */
const drawn = new Map<string, DiagramImage>();
const MAX_KEPT = 60;

async function draw(source: string): Promise<DiagramImage> {
  const { svg, width, height, title } = await renderDiagram(source, diagramColors());
  const image: DiagramImage = {
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    width,
    height,
    title,
  };
  drawn.set(source, image);
  const oldest = drawn.keys().next().value;
  if (drawn.size > MAX_KEPT && oldest !== undefined) drawn.delete(oldest);
  return image;
}

/** The picture of a diagram's source, drawn once the source has settled. */
export function useDiagram(source: string): DiagramState {
  const [state, setState] = React.useState<DiagramState>(() => ({
    image: drawn.get(source) ?? null,
    error: null,
  }));
  const first = React.useRef(true);
  React.useEffect(() => {
    let current = true;
    let complaint: number | undefined;
    const run = (): void => {
      if (source.trim() === '') {
        setState({ image: null, error: null });
        return;
      }
      const known = drawn.get(source);
      (known === undefined ? draw(source) : Promise.resolve(known)).then(
        (image) => {
          if (current) setState({ image, error: null });
        },
        (reason: unknown) => {
          if (!current) return;
          const error =
            reason instanceof DiagramError
              ? { reason: reason.reason, line: reason.line, message: reason.message }
              : { reason: 'invalid' as const, line: null, message: '' };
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
  }, [source]);
  return state;
}
