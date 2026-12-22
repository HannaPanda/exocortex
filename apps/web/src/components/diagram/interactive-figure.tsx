'use client';

import { defineDirective } from '@json-render/core';
import {
  type ComponentRegistry,
  type ComponentRenderProps,
  JSONUIProvider,
  Renderer,
  useBoundProp,
} from '@json-render/react';
import { StepForwardIcon } from 'lucide-react';
import * as React from 'react';
import { z } from 'zod';

import { evaluateFormula, type FormulaNode, type FormulaValue } from '@exocortex/contracts';
import { Button, cn, Slider, Switch } from '@exocortex/ui';

import { useFormatter } from '@/lib/formatter';

import { type DrawnFigure } from './use-diagram';

/**
 * An interactive figure (issue #424, ADR-149), drawn from a definition
 * `checkFigure` let through.
 *
 * `json-render` holds the state and walks the tree; every element is one of
 * our own components and every computed value our own formula. What a reader
 * moves stays in this browser: nothing is stored, and no model is asked.
 */
type Props = Readonly<Record<string, unknown>>;

const num = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

/** A size is never negative, whatever a formula came to. */
const size = (value: unknown): number => Math.max(0, num(value));

const FormatContext = React.createContext<(value: number) => string>(String);

function useShown(value: unknown): string {
  const format = React.use(FormatContext);
  if (typeof value === 'number') return format(value);
  return typeof value === 'string' ? value : '';
}

function Panel({ element, children }: ComponentRenderProps<Props>) {
  const title = String(element.props.title ?? '');
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-3">
      <p className="text-sm font-medium">{title}</p>
      {children}
    </div>
  );
}

function Text({ element }: ComponentRenderProps<Props>) {
  return <p className="text-sm break-words tabular-nums">{useShown(element.props.text)}</p>;
}

function FigureSlider({ element, bindings }: ComponentRenderProps<Props>) {
  const { props } = element;
  const [value, setValue] = useBoundProp<number>(num(props.value), bindings?.value);
  const label = String(props.label ?? '');
  return (
    <div className="flex max-w-md flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span>{label}</span>
        <span className="text-muted-foreground tabular-nums">{useShown(value)}</span>
      </div>
      <Slider
        thumbLabel={label}
        min={num(props.min)}
        max={num(props.max)}
        step={num(props.step)}
        value={value ?? 0}
        onValueChange={(next) => setValue(num(Array.isArray(next) ? next[0] : next))}
      />
    </div>
  );
}

function FigureToggle({ element, bindings }: ComponentRenderProps<Props>) {
  const [value, setValue] = useBoundProp<boolean>(element.props.value === true, bindings?.value);
  return (
    <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
      <Switch checked={value === true} onCheckedChange={(next) => setValue(next)} />
      {String(element.props.label ?? '')}
    </label>
  );
}

function Player({ element, bindings }: ComponentRenderProps<Props>) {
  const { props } = element;
  const [value, setValue] = useBoundProp<number>(num(props.value), bindings?.value);
  const steps = num(props.steps);
  const step = Math.trunc(value ?? 0);
  return (
    <div className="flex items-center gap-3">
      <Button variant="outline" size="sm" onClick={() => setValue((step + 1) % steps)}>
        <StepForwardIcon /> {String(props.label ?? '')}
      </Button>
      <span role="status" className="text-sm text-muted-foreground tabular-nums">
        {String((((step % steps) + steps) % steps) + 1)} / {String(steps)}
      </span>
    </div>
  );
}

function Drawing({ element, children }: ComponentRenderProps<Props>) {
  const width = size(element.props.width);
  const height = size(element.props.height);
  return (
    <svg
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      style={{ maxWidth: width }}
      className="h-auto w-full"
      role="presentation"
    >
      {children}
    </svg>
  );
}

const moving = 'transition-all duration-200 motion-reduce:transition-none';
const stroke = (tone: unknown): string =>
  tone === 'active' ? 'stroke-primary' : 'stroke-muted-foreground';
const fill = (tone: unknown): string => (tone === 'active' ? 'fill-primary' : 'fill-card');

function Line({ element: { props } }: ComponentRenderProps<Props>) {
  return (
    <line
      x1={num(props.x1)}
      y1={num(props.y1)}
      x2={num(props.x2)}
      y2={num(props.y2)}
      strokeWidth={size(props.width)}
      strokeLinecap="round"
      className={cn(stroke(props.tone), moving)}
    />
  );
}

function Circle({ element: { props } }: ComponentRenderProps<Props>) {
  return (
    <circle
      cx={num(props.x)}
      cy={num(props.y)}
      r={size(props.r)}
      className={cn(fill(props.tone), stroke(props.tone), moving)}
    />
  );
}

function Rect({ element: { props } }: ComponentRenderProps<Props>) {
  return (
    <rect
      x={num(props.x)}
      y={num(props.y)}
      width={size(props.width)}
      height={size(props.height)}
      rx={3}
      className={cn(fill(props.tone), stroke(props.tone), moving)}
    />
  );
}

function Label({ element: { props } }: ComponentRenderProps<Props>) {
  return (
    <text
      x={num(props.x)}
      y={num(props.y)}
      textAnchor="middle"
      dominantBaseline="central"
      fontSize={12}
      className={cn('fill-foreground', props.tone === 'active' && 'font-medium')}
    >
      {useShown(props.text)}
    </text>
  );
}

const REGISTRY: ComponentRegistry = {
  Panel,
  Text,
  Slider: FigureSlider,
  Toggle: FigureToggle,
  Player,
  Drawing,
  Line,
  Circle,
  Rect,
  Label,
};

function stateValue(state: Readonly<Record<string, unknown>>, name: string): FormulaValue {
  const value = Object.hasOwn(state, name) ? state[name] : null;
  return typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean'
    ? value
    : null;
}

/** `{"$expr": "…"}` in a definition: our formula language over the figure's state. */
function formulaDirective(
  formulas: ReadonlyMap<string, FormulaNode>,
  formatNumber: (value: number) => string,
) {
  return defineDirective({
    name: '$expr',
    schema: z.object({ $expr: z.string() }),
    resolve: ({ $expr }, { stateModel }) => {
      const node = formulas.get($expr);
      if (node === undefined) return null;
      return evaluateFormula(node, { read: (name) => stateValue(stateModel, name), formatNumber });
    },
  });
}

export function InteractiveFigure({ drawn }: { drawn: DrawnFigure }) {
  const format = useFormatter();
  const { figure, formulas } = drawn;
  const formatNumber = React.useCallback(
    (value: number) => format.number(value, { maximumFractionDigits: 6 }),
    [format],
  );
  const directives = React.useMemo(
    () => [formulaDirective(formulas, formatNumber)],
    [formulas, formatNumber],
  );
  // A changed definition starts again from its own state.
  const version = useVersion(figure);
  return (
    <FormatContext value={formatNumber}>
      <JSONUIProvider
        key={version}
        registry={REGISTRY}
        initialState={{ ...figure.state }}
        directives={directives}
      >
        <Renderer spec={{ root: figure.root, elements: figure.elements }} registry={REGISTRY} />
      </JSONUIProvider>
    </FormatContext>
  );
}

function useVersion(value: unknown): number {
  const [seen, setSeen] = React.useState({ value, version: 0 });
  if (seen.value === value) return seen.version;
  setSeen({ value, version: seen.version + 1 });
  return seen.version + 1;
}
