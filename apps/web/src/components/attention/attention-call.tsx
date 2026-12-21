'use client';

import { useTranslations } from 'next-intl';

import { type AttentionCall } from '@exocortex/contracts';

/**
 * The refused call an approval is about (issue #427, ADR-141), shown before
 * anybody decides: the tool, and for an external one the server, then every
 * value exactly as it would be sent. Values are text, rendered as text: React
 * escapes them, so a value that looks like markup is shown as what it is. A
 * long value shows its beginning and unfolds whole on request, because what
 * hides at the end of a value is what somebody would want hidden.
 *
 * The warning above the values is not decoration: these values were chosen
 * after the run read something from outside, which is why the call was
 * stopped at all.
 */

/** A value longer than this shows its beginning first. */
const PREVIEW_CHARS = 280;

export function AttentionCallDetails({ call, open }: { call: AttentionCall; open: boolean }) {
  const t = useTranslations('attention.call');
  const tool =
    call.external === null
      ? call.tool
      : t('externalTool', {
          tool: call.external.toolTitle ?? call.external.toolName,
          server: call.external.serverName,
        });

  return (
    <div className="flex flex-col gap-2" data-testid="attention-call">
      <div className="max-w-measure border-l-2 border-border pl-3">
        <p className="text-xs font-medium text-muted-foreground">{t('toolLabel')}</p>
        <p className="font-mono text-xs break-all">{tool}</p>
      </div>
      {open ? (
        <p
          role="note"
          className="max-w-measure rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-warning"
        >
          {t('warning')}
        </p>
      ) : null}
      <div className="flex flex-col gap-1">
        <p className="text-xs font-medium text-muted-foreground">{t('valuesLabel')}</p>
        {call.values.length === 0 ? (
          <p className="text-muted-foreground">{t('noValues')}</p>
        ) : (
          <dl className="flex flex-col gap-2" data-testid="attention-call-values">
            {call.values.map((value, index) => (
              <div key={`${value.name}-${String(index)}`} className="flex flex-col gap-0.5">
                <dt className="font-mono text-xs text-muted-foreground">
                  {value.name === '' ? t('unnamedValue') : value.name}
                </dt>
                <dd>
                  <CallValue text={value.text} />
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      {open ? (
        <p className={call.expired ? 'text-destructive-text' : 'text-xs text-muted-foreground'}>
          {call.expired ? t('expired') : t('expiresAt', { at: new Date(call.expiresAt) })}
        </p>
      ) : null}
    </div>
  );
}

function CallValue({ text }: { text: string }) {
  const t = useTranslations('attention.call');
  const valueClass =
    'max-w-measure rounded-md bg-muted px-2 py-1 font-mono text-xs whitespace-pre-wrap break-all';
  if (text.length <= PREVIEW_CHARS) return <p className={valueClass}>{text}</p>;
  return (
    <details className="max-w-measure">
      <summary className="cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
        <span className={`${valueClass} inline-block`}>{`${text.slice(0, PREVIEW_CHARS)}…`}</span>
        <span className="mt-1 block text-xs text-muted-foreground hover:text-foreground">
          {t('showWhole', { count: text.length })}
        </span>
      </summary>
      <p className={`${valueClass} mt-1`}>{text}</p>
    </details>
  );
}
