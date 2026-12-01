'use client';

import {
  AlertCircleIcon,
  CircleDashedIcon,
  Loader2Icon,
  RotateCwIcon,
  SparklesIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  AI_FILL_CELL_ERROR_CODES,
  type AiFillCellErrorCode,
  type AiFillStartResponse,
  type DatabaseProperty,
  type DatabaseRow,
  type DatabaseRowAiCell,
} from '@exocortex/contracts';
import { cn, Tooltip, TooltipContent, TooltipTrigger } from '@exocortex/ui';

import { useFormatter } from '@/lib/formatter';

import { CELL_MARK_ATTRIBUTE } from './column-fit';

/** What a request to fill a cell answered, for the cell that asked. */
export interface FillCallbacks {
  onStarted?: (result: AiFillStartResponse) => void;
  onError?: (error: Error) => void;
}

type AiFillT = ReturnType<typeof useTranslations<'database.aiFill'>>;

/**
 * A press of a cell's button, from the press until the cell's mark moves on
 * (a batch holds it, or the attempt settled): the button spins at once rather
 * than after the next refetch, and a request that started nothing or was
 * refused says why (issue #331).
 */
function useCellAsk(
  t: AiFillT,
  mark: DatabaseRowAiCell | undefined,
  onFill: (callbacks: FillCallbacks) => void,
) {
  const markKey = `${mark?.state ?? 'none'}:${mark?.runId ?? ''}:${mark?.at ?? ''}`;
  const [askedAt, setAskedAt] = React.useState<string | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const ask = (): void => {
    setProblem(null);
    setAskedAt(markKey);
    onFill({
      onStarted: (result) => {
        if (result.run !== null) return;
        setAskedAt(null);
        setProblem(nothingToFill(t, result));
      },
      onError: (error) => {
        setAskedAt(null);
        setProblem(t('startFailed', { reason: error.message }));
      },
    });
  };
  return {
    asking: askedAt !== null && askedAt === markKey,
    problem,
    ask,
    clearProblem: () => setProblem(null),
  };
}

/**
 * What a cell says about the AI (issue #237): its value is the AI's (with the
 * time), a batch is filling it, or the last attempt failed or found nothing,
 * with a way to try again. A column with an instruction offers to fill an
 * empty cell on hover. Drawn in the corner, over the cell's own editor.
 */
export function AiCellMark({
  row,
  property,
  empty,
  readOnly,
  onFill,
}: {
  row: DatabaseRow;
  property: DatabaseProperty;
  empty: boolean;
  readOnly: boolean;
  onFill: (callbacks: FillCallbacks) => void;
}) {
  const t = useTranslations('database.aiFill');
  const format = useFormatter();
  const mark = row.aiCells?.find((entry) => entry.propertyId === property.id);
  const configured = property.ai !== null && property.ai !== undefined;
  const press = useCellAsk(t, mark, onFill);
  const [tipOpen, setTipOpen] = React.useState(false);
  const idle = !press.asking && press.problem === null;
  if (mark === undefined && (!configured || readOnly || !empty) && idle) return null;

  const view = presentMark(t, markLook(t, mark, markTime(format, mark), readOnly), press, mark);

  return (
    <Tooltip
      open={tipOpen || press.problem !== null}
      onOpenChange={(open) => {
        setTipOpen(open);
        if (!open) press.clearProblem();
      }}
    >
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={view.label}
            aria-busy={view.busy}
            data-testid={`ai-cell-${row.document.id}-${property.id}`}
            data-state={view.state}
            {...{ [CELL_MARK_ATTRIBUTE]: '' }}
            disabled={!view.retry}
            onClick={(event) => {
              event.stopPropagation();
              if (view.retry) press.ask();
            }}
            className={cn(
              'absolute right-0.5 top-0.5 z-10 inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground',
              'bg-background/80 hover:bg-accent hover:text-foreground disabled:cursor-default [&_svg]:size-3.5',
              view.state === 'offer'
                ? 'opacity-0 focus-visible:opacity-100 group-hover/cell:opacity-100 pointer-coarse:opacity-100'
                : null,
            )}
          >
            {view.icon}
          </button>
        }
      />
      <TooltipContent data-testid={`ai-cell-tip-${row.document.id}-${property.id}`}>
        {view.label}
      </TooltipContent>
    </Tooltip>
  );
}

function markTime(format: ReturnType<typeof useFormatter>, mark: DatabaseRowAiCell | undefined) {
  if (mark?.at === null || mark?.at === undefined) return '';
  return format.dateTime(new Date(mark.at), { dateStyle: 'short', timeStyle: 'short' });
}

interface Look {
  icon: React.ReactNode;
  label: string;
  retry: boolean;
}

interface MarkView extends Look {
  /** `data-state`: the mark's state, `offer` for none, `starting` or `refused` after a press. */
  state: string;
  busy: boolean;
}

/**
 * What the button shows: the mark's own look, overridden while a press is
 * starting or after one was refused; pressing a mark renews what is there,
 * which the label says and the icon draws for anything but the AI's value.
 */
function presentMark(
  t: AiFillT,
  look: Look,
  press: { asking: boolean; problem: string | null },
  mark: DatabaseRowAiCell | undefined,
): MarkView {
  if (press.asking) {
    return {
      icon: <Loader2Icon className="animate-spin" />,
      label: t('markStarting'),
      retry: false,
      state: 'starting',
      busy: true,
    };
  }
  if (press.problem !== null) {
    return {
      icon: <AlertCircleIcon className="text-destructive-text" />,
      label: press.problem,
      retry: look.retry,
      state: 'refused',
      busy: false,
    };
  }
  const state = mark?.state ?? 'offer';
  const again = look.retry && mark !== undefined;
  return {
    icon: again && state !== 'filled' ? <RotateCwIcon /> : look.icon,
    label: again ? `${look.label} ${t('fillAgain')}` : look.label,
    retry: look.retry,
    state,
    busy: state === 'pending',
  };
}

/** Why pressing a cell's button started nothing, in the words of the count. */
function nothingToFill(t: AiFillT, result: AiFillStartResponse): string {
  if (result.skippedActive > 0) return t('nothing.active');
  if (result.skippedForbidden > 0) return t('nothing.forbidden');
  if (result.skippedNotEmpty > 0) return t('nothing.notAiValue');
  return t('nothing.other');
}

/** How a cell's mark looks and whether pressing it fills the cell again. */
function markLook(
  t: AiFillT,
  mark: DatabaseRowAiCell | undefined,
  when: string,
  readOnly: boolean,
): Look {
  switch (mark?.state) {
    case 'pending':
      return {
        icon: <Loader2Icon className="animate-spin" />,
        label: t('markPending'),
        retry: false,
      };
    case 'filled':
      return { icon: <SparklesIcon />, label: t('markFilled', { when }), retry: !readOnly };
    case 'failed':
      return {
        icon: <AlertCircleIcon className="text-destructive-text" />,
        label: t('markFailed', { when, reason: t(`errors.${cellErrorCode(mark.errorCode)}`) }),
        retry: !readOnly,
      };
    case 'empty':
      return { icon: <CircleDashedIcon />, label: t('markEmpty', { when }), retry: !readOnly };
    default:
      return { icon: <SparklesIcon />, label: t('fillCell'), retry: true };
  }
}

/** A row's error code as one the catalogue words; anything unknown reads as a failed call. */
function cellErrorCode(code: string | null): AiFillCellErrorCode {
  return (AI_FILL_CELL_ERROR_CODES as readonly string[]).includes(code ?? '')
    ? (code as AiFillCellErrorCode)
    : 'model_failed';
}
