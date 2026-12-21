import { callApprovalSubjectSchema, callApprovalValues } from '@exocortex/contracts';

import { type ChannelTranslator } from './replies';

/**
 * A Telegram notice about an approval of a refused call (issue #427,
 * ADR-141), when the person switched approval buttons on.
 *
 * A button decides exactly the values of the call, which arose after the run
 * read foreign text; a person must see them where they decide. So, unlike
 * every other notice (ADR-135), this one carries the call: the tool and every
 * value, as plain text the notice escapes, under the warning the browser's
 * card shows. Only whole values: a call whose values do not fit gets no
 * buttons at all and is decided in the browser, because a shortened value is
 * a value the person did not see. Without buttons the notice stays a title
 * and a link, and carries nothing of the call.
 */

/** The longest value a notice shows whole. */
export const CALL_NOTICE_MAX_VALUE_CHARS = 500;
/** All values together; well below Telegram's 4,096 characters per message. */
export const CALL_NOTICE_MAX_TOTAL_CHARS = 1_500;

export interface CallNotice {
  lines: string[];
  /** Whether every value is in `lines` whole, which is what a button may decide. */
  complete: boolean;
}

/** The notice's lines for a stored subject, or null when it is not a call. */
export function callNotice(subject: unknown, t: ChannelTranslator): CallNotice | null {
  const parsed = callApprovalSubjectSchema.safeParse(subject);
  if (!parsed.success) return null;
  const call = parsed.data;
  const tool =
    call.external === null
      ? call.tool
      : `${call.external.serverName}: ${call.external.toolTitle ?? call.external.toolName}`;
  const values = callApprovalValues(call.arguments);
  const total = values.reduce((sum, value) => sum + value.name.length + value.text.length, 0);
  const complete =
    total <= CALL_NOTICE_MAX_TOTAL_CHARS &&
    values.every((value) => value.text.length <= CALL_NOTICE_MAX_VALUE_CHARS);
  const head = t('telegram.notice.callTool', { tool });
  if (!complete) return { lines: [head, t('telegram.notice.callTooLong')], complete };
  return {
    lines: [
      head,
      t('telegram.notice.callWarning'),
      ...values.map((value) => (value.name === '' ? value.text : `${value.name}: ${value.text}`)),
      t('telegram.notice.callButtons'),
    ],
    complete,
  };
}
