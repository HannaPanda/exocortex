'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  MEMBER_MESSAGE_BODY_MAX,
  MEMBER_MESSAGE_TITLE_MAX,
  type SendMemberMessageResponse,
} from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from '@exocortex/ui';

import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';
import { useMemberMessageRecipients, useSendMemberMessage } from '@/lib/api/member-message-queries';

/**
 * A short message to somebody one works with, delivered as push
 * (issue #394, ADR-117).
 *
 * Opened from the palette anywhere, and from the member list with the person
 * already chosen. The dialog stays open after a send and empties its fields,
 * with the outcome on screen: whether it went out, without the page, or to
 * nobody because no device of theirs listens. A quiet "sent" for a message
 * that reached nobody would be the one wrong answer here.
 */
export function MemberMessageDialog({
  open,
  onOpenChange,
  recipientId: initialRecipientId = null,
  documentId = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Chosen in advance, from the member list. */
  recipientId?: string | null;
  /** The page on screen, offered as the link. */
  documentId?: string | null;
}) {
  const t = useTranslations('dialogs.memberMessage');
  const recipientsQuery = useMemberMessageRecipients(open);
  const send = useSendMemberMessage();
  const [recipientId, setRecipientId] = React.useState<string | null>(initialRecipientId);
  const [title, setTitle] = React.useState('');
  const [body, setBody] = React.useState('');
  const [attachPage, setAttachPage] = React.useState(true);
  const [last, setLast] = React.useState<{
    name: string;
    result: SendMemberMessageResponse;
    askedForLink: boolean;
  } | null>(null);

  const recipients = recipientsQuery.data?.recipients ?? [];
  const chosen = recipients.find((recipient) => recipient.userId === recipientId) ?? null;

  /* Every way out goes through here, so a reopened dialog starts empty. */
  const changeOpen = (next: boolean): void => {
    if (!next) {
      setTitle('');
      setBody('');
      setLast(null);
      setAttachPage(true);
      send.reset();
    }
    onOpenChange(next);
  };

  // The member list opens the dialog for one person after another; the
  // person it was opened for is the one chosen, without an effect.
  const [openedFor, setOpenedFor] = React.useState(initialRecipientId);
  if (openedFor !== initialRecipientId) {
    setOpenedFor(initialRecipientId);
    setRecipientId(initialRecipientId);
  }

  const canSend =
    chosen !== null && title.trim().length > 0 && body.trim().length > 0 && !send.isPending;

  const submit = (): void => {
    if (!canSend) return;
    const withLink = documentId !== null && attachPage;
    void send
      .mutateAsync({
        recipientId: chosen.userId,
        title: title.trim(),
        body: body.trim(),
        ...(withLink ? { documentId } : {}),
      })
      .then((result) => {
        setLast({ name: chosen.name, result, askedForLink: withLink });
        setTitle('');
        setBody('');
      })
      .catch(() => {
        // Rendered from `send.error` below; what was typed stays.
      });
  };

  const errorCode = send.error instanceof ApiError ? send.error.code : undefined;

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent data-testid="member-message-dialog">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        {send.isError ? (
          <Alert variant="destructive" data-testid="member-message-error">
            <AlertDescription>
              {errorCode === 'rate_limited' ? t('rateLimited') : messageForCode(errorCode)}
            </AlertDescription>
          </Alert>
        ) : null}

        {recipientsQuery.isSuccess && recipients.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="member-message-nobody">
            {t('noRecipients')}
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="member-message-recipient">{t('recipient')}</Label>
              <Select
                value={recipientId ?? ''}
                onValueChange={(value) => setRecipientId(value === '' ? null : String(value))}
              >
                <SelectTrigger
                  id="member-message-recipient"
                  className="w-full"
                  data-testid="member-message-recipient"
                >
                  <SelectValue>
                    {() => (chosen === null ? t('recipientPlaceholder') : chosen.name)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {recipients.map((recipient) => (
                    <SelectItem key={recipient.userId} value={recipient.userId}>
                      <span className="flex items-center gap-2">
                        {recipient.name}
                        {recipient.connection === 'share' ? (
                          <span className="text-xs text-muted-foreground">{t('viaShare')}</span>
                        ) : null}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="member-message-title">{t('subject')}</Label>
              <Input
                id="member-message-title"
                value={title}
                maxLength={MEMBER_MESSAGE_TITLE_MAX}
                data-testid="member-message-title"
                aria-describedby="member-message-title-count"
                onChange={(event) => setTitle(event.target.value)}
              />
              <span
                id="member-message-title-count"
                className="exocortex-numeric self-end text-xs text-muted-foreground"
              >
                {t('counter', { count: title.length, max: MEMBER_MESSAGE_TITLE_MAX })}
              </span>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="member-message-body">{t('body')}</Label>
              <Textarea
                id="member-message-body"
                rows={4}
                value={body}
                maxLength={MEMBER_MESSAGE_BODY_MAX}
                data-testid="member-message-body"
                aria-describedby="member-message-body-count"
                onChange={(event) => setBody(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                    event.preventDefault();
                    submit();
                  }
                }}
              />
              <span
                id="member-message-body-count"
                className="exocortex-numeric self-end text-xs text-muted-foreground"
              >
                {t('counter', { count: body.length, max: MEMBER_MESSAGE_BODY_MAX })}
              </span>
            </div>

            {documentId === null ? null : (
              <div className="flex items-center gap-2">
                <Checkbox
                  id="member-message-attach"
                  checked={attachPage}
                  data-testid="member-message-attach"
                  onCheckedChange={(checked) => setAttachPage(checked)}
                />
                <Label htmlFor="member-message-attach" className="font-normal">
                  {t('attachPage')}
                </Label>
              </div>
            )}
          </div>
        )}

        {last === null ? null : <MessageOutcome {...last} />}

        <DialogFooter>
          <Button variant="ghost" onClick={() => changeOpen(false)}>
            {t('cancel')}
          </Button>
          <Button onClick={submit} disabled={!canSend} data-testid="member-message-send">
            {t('send')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What became of the last message, said so that "sent to nobody" is never a quiet success. */
function MessageOutcome({
  name,
  result,
  askedForLink,
}: {
  name: string;
  result: SendMemberMessageResponse;
  askedForLink: boolean;
}) {
  const t = useTranslations('dialogs.memberMessage');
  let text = t('sent', { name });
  if (!result.queued) text = t('notListening', { name });
  else if (askedForLink && !result.linkIncluded) text = t('sentWithoutLink', { name });
  return (
    <p role="status" className="text-sm text-muted-foreground" data-testid="member-message-outcome">
      {text}
    </p>
  );
}
