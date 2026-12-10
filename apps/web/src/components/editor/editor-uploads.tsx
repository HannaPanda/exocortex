'use client';

import { XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { Button, Progress } from '@exocortex/ui';

/** A file on its way onto the page (issue #272). */
interface PendingUpload {
  localId: number;
  name: string;
  /** Share of the bytes that arrived, 0 to 1. */
  progress: number;
  cancel: () => void;
}

let uploadCounter = 0;

export interface EditorUploads {
  uploads: readonly PendingUpload[];
  /**
   * Runs one upload and shows it while it runs: its name, how far it got and
   * a way to cancel it. Answers what `run` returned, or null when it failed
   * (after `onFailed`) or was cancelled (without it).
   */
  track: <T>(
    name: string,
    run: (signal: AbortSignal, onProgress: (share: number) => void) => Promise<T>,
    onFailed: () => void,
  ) => Promise<T | null>;
}

/**
 * The files being uploaded into the editor (issue #272): a video of a few
 * gigabytes takes minutes, and its block only appears once it is there.
 */
export function useEditorUploads(): EditorUploads {
  const [uploads, setUploads] = React.useState<PendingUpload[]>([]);

  const track = React.useCallback<EditorUploads['track']>(async (name, run, onFailed) => {
    const controller = new AbortController();
    uploadCounter += 1;
    const localId = uploadCounter;
    setUploads((current) => [
      ...current,
      { localId, name, progress: 0, cancel: () => controller.abort() },
    ]);
    const onProgress = (progress: number): void =>
      setUploads((current) =>
        current.map((entry) => (entry.localId === localId ? { ...entry, progress } : entry)),
      );
    try {
      return await run(controller.signal, onProgress);
    } catch {
      if (!controller.signal.aborted) onFailed();
      return null;
    } finally {
      setUploads((current) => current.filter((entry) => entry.localId !== localId));
    }
  }, []);

  return { uploads, track };
}

/** The list of uploads under the editor, with a progress bar and a cancel each. */
export function EditorUploadList({ uploads }: { uploads: readonly PendingUpload[] }) {
  const t = useTranslations('editor.surface');
  if (uploads.length === 0) return null;
  return (
    <ul className="mt-2 space-y-1" aria-live="polite" data-testid="editor-uploads">
      {uploads.map((upload) => (
        <li key={upload.localId} className="flex items-center gap-2 text-xs">
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {t('uploading', { name: upload.name, share: upload.progress })}
          </span>
          <Progress
            className="w-32 shrink-0"
            value={upload.progress * 100}
            label={t('uploadProgress', { name: upload.name })}
          />
          <Button variant="ghost" size="sm" onClick={upload.cancel}>
            <XIcon /> {t('uploadCancel')}
          </Button>
        </li>
      ))}
    </ul>
  );
}
