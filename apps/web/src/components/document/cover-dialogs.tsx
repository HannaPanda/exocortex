'use client';

import { LinkIcon, LoaderCircleIcon, SparklesIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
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
  Textarea,
} from '@exocortex/ui';

import { usePersistentState } from '@/lib/use-persistent-state';

/*
 * The two dialogs behind the cover menu: what the AI should draw (issue
 * #224) and which address a picture comes from (issue #335). Split from
 * `page-cover.tsx`, which owns the menu and the cover itself.
 */

/** What the prompt dialog remembers for a page (issue #224). */
export interface CoverDraft {
  prompt: string;
  /** "Kontext aus der Seite": title, headings and summary go to the model too. */
  pageContext: boolean;
}

const EMPTY_DRAFT: CoverDraft = { prompt: '', pageContext: false };

function parseDraft(raw: string): CoverDraft {
  const value: unknown = JSON.parse(raw);
  if (typeof value !== 'object' || value === null) return EMPTY_DRAFT;
  const { prompt, pageContext } = value as Record<string, unknown>;
  return {
    prompt: typeof prompt === 'string' ? prompt.slice(0, 1_000) : '',
    pageContext: pageContext === true,
  };
}

/**
 * The prompt and the context choice, kept per page in this browser (issue
 * #224). A prompt survives closing the dialog, sending it, a failed picture,
 * the swap from "add" to "regenerate" once the first cover is there, and a
 * reload, so trying a variation means changing a word rather than retyping
 * the idea. It stays on the device and never reaches the server until it is
 * sent; where the browser refuses storage, it lives for the tab
 * (`usePersistentState`). An empty field is how a person forgets it.
 */
function useCoverDraft(documentId: string): [CoverDraft, (draft: CoverDraft) => void] {
  return usePersistentState(`exocortex.cover.draft.${documentId}`, EMPTY_DRAFT, parseDraft);
}

/** The shortest prompt the API accepts on its own, without the page context. */
const MIN_PROMPT_CHARS = 3;

interface CoverPromptDialogProps {
  documentId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (draft: CoverDraft) => void;
}

/**
 * Asks what the picture should show: in the person's words, from the page
 * itself, or both. The page context is a choice made each time it is wanted
 * and remembered with the prompt, never a default, because it sends page text
 * to the image model.
 */
export function CoverPromptDialog({
  documentId,
  open,
  onOpenChange,
  onSubmit,
}: CoverPromptDialogProps) {
  const t = useTranslations('document.cover');
  const [draft, setDraft] = useCoverDraft(documentId);
  const ready = draft.pageContext || draft.prompt.trim().length >= MIN_PROMPT_CHARS;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('promptTitle')}</DialogTitle>
          <DialogDescription>{t('promptDescription')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor="cover-prompt">
            {draft.pageContext ? t('promptLabelOptional') : t('promptLabel')}
          </Label>
          <Textarea
            id="cover-prompt"
            rows={4}
            maxLength={1_000}
            data-testid="cover-prompt-input"
            placeholder={t('promptPlaceholder')}
            value={draft.prompt}
            onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
          />
        </div>
        {/* One label around box and words, so the whole line is the hit target. */}
        <label className="flex items-start gap-2">
          <Checkbox
            className="mt-0.5"
            checked={draft.pageContext}
            data-testid="cover-page-context"
            aria-describedby="cover-page-context-hint"
            onCheckedChange={(checked) => setDraft({ ...draft, pageContext: checked === true })}
          />
          <span className="flex flex-col gap-1">
            <span className="text-sm leading-none font-medium">{t('pageContextLabel')}</span>
            <span id="cover-page-context-hint" className="text-xs text-muted-foreground">
              {t('pageContextHint')}
            </span>
          </span>
        </label>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('cancel')}
          </Button>
          <Button
            disabled={!ready}
            data-testid="cover-prompt-submit"
            onClick={() => {
              // The draft stays: a picture that did not turn out is retried by
              // changing a word, not by typing the idea again.
              onSubmit(draft);
              onOpenChange(false);
            }}
          >
            <SparklesIcon /> {t('generate')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface CoverLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending: boolean;
  error: string | null;
  onSubmit: (url: string) => void;
}

/**
 * "Link" in the cover menu (issue #335): the address of a picture on the web.
 * The API fetches it through the address check every import uses (#212), so
 * the dialog only asks for an address that parses and leaves the rest to it.
 */
export function CoverLinkDialog({
  open,
  onOpenChange,
  pending,
  error,
  onSubmit,
}: CoverLinkDialogProps) {
  const t = useTranslations('document.cover');
  const [url, setUrl] = React.useState('');
  const valid = URL.canParse(url.trim());

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setUrl('');
      }}
    >
      <DialogContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid && !pending) onSubmit(url.trim());
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('linkTitle')}</DialogTitle>
            <DialogDescription>{t('linkDescription')}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="cover-link">{t('linkLabel')}</Label>
            <Input
              id="cover-link"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              maxLength={2048}
              data-testid="cover-link-input"
              placeholder={t('linkPlaceholder')}
              value={url}
              aria-describedby={error === null ? undefined : 'cover-link-error'}
              onChange={(event) => setUrl(event.target.value)}
            />
            {error === null ? null : (
              <p id="cover-link-error" role="alert" className="text-xs text-destructive-text">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('cancel')}
            </Button>
            <Button type="submit" disabled={!valid || pending} data-testid="cover-link-submit">
              {pending ? <LoaderCircleIcon className="motion-safe:animate-spin" /> : <LinkIcon />}{' '}
              {pending ? t('linkPending') : t('linkSubmit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
