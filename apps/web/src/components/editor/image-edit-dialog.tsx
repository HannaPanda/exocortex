'use client';

import { type Editor } from '@tiptap/react';
import {
  FlipHorizontal2Icon,
  FlipVertical2Icon,
  MaximizeIcon,
  RotateCcwIcon,
  RotateCwIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  attachmentDownloadPath,
  type EditImageRequestInput,
  type EditImageResponse,
  type ImageEditCrop,
  type ImageEditRotation,
} from '@exocortex/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@exocortex/ui';

import { apiRequest } from '@/lib/api/client';

/** The picture's attachment id, when its address is one of ours. */
export function attachmentIdOfImage(src: unknown): string | null {
  if (typeof src !== 'string') return null;
  const match = /^\/api\/attachments\/([A-Za-z0-9_-]+)\/download(?:\?.*)?$/.exec(src);
  return match?.[1] ?? null;
}

const FULL: ImageEditCrop = { x: 0, y: 0, width: 1, height: 1 };
/** The smallest crop, as a share of either edge: still a handle to grab. */
const MIN_SHARE = 0.05;
/** One arrow press, as a share of the edge. */
const KEY_STEP = 0.01;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isFull(crop: ImageEditCrop): boolean {
  const eps = 1e-3;
  return crop.x < eps && crop.y < eps && crop.width > 1 - eps && crop.height > 1 - eps;
}

/** Keeps a crop inside the picture and no smaller than `MIN_SHARE`. */
function fitCrop(crop: ImageEditCrop): ImageEditCrop {
  const width = clamp(crop.width, MIN_SHARE, 1);
  const height = clamp(crop.height, MIN_SHARE, 1);
  return {
    x: clamp(crop.x, 0, 1 - width),
    y: clamp(crop.y, 0, 1 - height),
    width,
    height,
  };
}

/**
 * The state of the edit as the server applies it: turn, then mirror, then
 * cut (`editImageRequestSchema`). The buttons describe what the person sees,
 * so each one is translated into that order here.
 */
interface EditState {
  rotate: ImageEditRotation;
  flipHorizontal: boolean;
  flipVertical: boolean;
  crop: ImageEditCrop;
}

const INITIAL: EditState = { rotate: 0, flipHorizontal: false, flipVertical: false, crop: FULL };

function turn(state: EditState, clockwise: boolean): EditState {
  // A turn after exactly one mirror runs the other way round underneath:
  // mirror · turn(r) seen turned once more is mirror · turn(r − 90).
  const mirrored = state.flipHorizontal !== state.flipVertical;
  const step = clockwise !== mirrored ? 90 : 270;
  const { x, y, width, height } = state.crop;
  return {
    ...state,
    rotate: ((state.rotate + step) % 360) as ImageEditRotation,
    crop: clockwise
      ? { x: 1 - y - height, y: x, width: height, height: width }
      : { x: y, y: 1 - x - width, width: height, height: width },
  };
}

function mirror(state: EditState, horizontal: boolean): EditState {
  const { crop } = state;
  return horizontal
    ? {
        ...state,
        flipHorizontal: !state.flipHorizontal,
        crop: { ...crop, x: 1 - crop.x - crop.width },
      }
    : {
        ...state,
        flipVertical: !state.flipVertical,
        crop: { ...crop, y: 1 - crop.y - crop.height },
      };
}

/** Draws the preview turned and mirrored the way the server will. */
function drawPreview(canvas: HTMLCanvasElement, image: HTMLImageElement, state: EditState): void {
  const quarter = state.rotate === 90 || state.rotate === 270;
  const width = quarter ? image.naturalHeight : image.naturalWidth;
  const height = quarter ? image.naturalWidth : image.naturalHeight;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (context === null) return;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, width, height);
  // Canvas transforms apply last-called first: the picture is turned, then
  // mirrored, then moved into place.
  context.translate(width / 2, height / 2);
  context.scale(state.flipHorizontal ? -1 : 1, state.flipVertical ? -1 : 1);
  context.rotate((state.rotate * Math.PI) / 180);
  context.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
}

type Drag =
  | { kind: 'move'; startX: number; startY: number; crop: ImageEditCrop }
  | {
      kind: 'corner';
      corner: 'nw' | 'ne' | 'sw' | 'se';
      startX: number;
      startY: number;
      crop: ImageEditCrop;
    };

const CORNERS = ['nw', 'ne', 'sw', 'se'] as const;

function dragTo(drag: Drag, dx: number, dy: number): ImageEditCrop {
  const { crop } = drag;
  if (drag.kind === 'move') {
    return {
      ...crop,
      x: clamp(crop.x + dx, 0, 1 - crop.width),
      y: clamp(crop.y + dy, 0, 1 - crop.height),
    };
  }
  let left = crop.x;
  let top = crop.y;
  let right = crop.x + crop.width;
  let bottom = crop.y + crop.height;
  if (drag.corner === 'nw' || drag.corner === 'sw') left = clamp(left + dx, 0, right - MIN_SHARE);
  else right = clamp(right + dx, left + MIN_SHARE, 1);
  if (drag.corner === 'nw' || drag.corner === 'ne') top = clamp(top + dy, 0, bottom - MIN_SHARE);
  else bottom = clamp(bottom + dy, top + MIN_SHARE, 1);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The turned and mirrored preview with the crop on top: a frame dragged by
 * its inside or its corners, or moved with the arrow keys (resized with
 * Shift). Everything is in shares of the picture, the unit the server takes.
 */
function CropFrame({
  image,
  loadFailed,
  state,
  hintId,
  onCrop,
}: {
  image: HTMLImageElement | null;
  loadFailed: boolean;
  state: EditState;
  hintId: string;
  onCrop: (update: (crop: ImageEditCrop) => ImageEditCrop) => void;
}) {
  const t = useTranslations('editor.image.edit');
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const frameRef = React.useRef<HTMLDivElement>(null);
  const dragRef = React.useRef<Drag | null>(null);

  const { rotate, flipHorizontal, flipVertical } = state;
  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null || image === null) return;
    drawPreview(canvas, image, { ...INITIAL, rotate, flipHorizontal, flipVertical });
  }, [image, rotate, flipHorizontal, flipVertical]);

  const share = (event: React.PointerEvent): { x: number; y: number } => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (rect === undefined || rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
    return {
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    };
  };

  const startDrag = (event: React.PointerEvent<HTMLElement>, drag: Drag): void => {
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragRef.current = drag;
  };

  const moveDrag = (event: React.PointerEvent<HTMLElement>): void => {
    const drag = dragRef.current;
    if (drag === null) return;
    const now = share(event);
    const next = dragTo(drag, now.x - drag.startX, now.y - drag.startY);
    onCrop(() => next);
  };

  const endDrag = (): void => {
    dragRef.current = null;
  };

  const onCropKey = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-KEY_STEP, 0],
      ArrowRight: [KEY_STEP, 0],
      ArrowUp: [0, -KEY_STEP],
      ArrowDown: [0, KEY_STEP],
    };
    const step = delta[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const [dx, dy] = step;
    const { shiftKey } = event;
    onCrop((crop) =>
      shiftKey
        ? fitCrop({ ...crop, width: crop.width + dx, height: crop.height + dy })
        : fitCrop({ ...crop, x: crop.x + dx, y: crop.y + dy }),
    );
  };

  const { crop } = state;
  const percent = (value: number): string => `${(value * 100).toFixed(3)}%`;

  return (
    <div className="flex min-h-48 items-center justify-center rounded-md bg-muted p-3">
      {loadFailed ? (
        <p className="text-sm text-muted-foreground">{t('loadFailed')}</p>
      ) : image === null ? (
        <p className="text-sm text-muted-foreground">{t('loading')}</p>
      ) : null}
      <div
        ref={frameRef}
        className="relative touch-none select-none"
        hidden={image === null || loadFailed}
      >
        <canvas
          ref={canvasRef}
          data-testid="image-edit-preview"
          className="block max-h-[55dvh] max-w-full"
        />
        {/* The shade outside the crop: four bands, so the crop itself
            shows the picture untouched. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 bg-background/70"
          style={{ height: percent(crop.y) }}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 bg-background/70"
          style={{ height: percent(1 - crop.y - crop.height) }}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute left-0 bg-background/70"
          style={{ top: percent(crop.y), height: percent(crop.height), width: percent(crop.x) }}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute right-0 bg-background/70"
          style={{
            top: percent(crop.y),
            height: percent(crop.height),
            width: percent(1 - crop.x - crop.width),
          }}
        />
        <div
          role="group"
          tabIndex={0}
          aria-label={t('cropArea')}
          aria-describedby={hintId}
          data-testid="image-edit-crop"
          className="absolute cursor-move border-2 border-primary outline-none focus-visible:ring-2 focus-visible:ring-ring"
          style={{
            left: percent(crop.x),
            top: percent(crop.y),
            width: percent(crop.width),
            height: percent(crop.height),
          }}
          onKeyDown={onCropKey}
          onPointerDown={(event) => {
            const at = share(event);
            startDrag(event, { kind: 'move', startX: at.x, startY: at.y, crop });
          }}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          {CORNERS.map((corner) => (
            <span
              key={corner}
              aria-hidden
              title={t('corner')}
              data-testid={`image-edit-corner-${corner}`}
              className={[
                'absolute size-4 rounded-sm border-2 border-primary bg-background',
                corner === 'nw' ? '-top-2 -left-2 cursor-nwse-resize' : '',
                corner === 'ne' ? '-top-2 -right-2 cursor-nesw-resize' : '',
                corner === 'sw' ? '-bottom-2 -left-2 cursor-nesw-resize' : '',
                corner === 'se' ? '-right-2 -bottom-2 cursor-nwse-resize' : '',
              ].join(' ')}
              onPointerDown={(event) => {
                const at = share(event);
                startDrag(event, { kind: 'corner', corner, startX: at.x, startY: at.y, crop });
              }}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

interface Target {
  pos: number;
  src: string;
  attachmentId: string;
}

/**
 * Crop, turn and mirror a picture on the page (issue #311).
 *
 * The preview is drawn in the browser from the stored preview copy; the cut
 * itself happens on the server from the original, so nothing is lost to the
 * smaller copy. The answer is a new attachment, and the picture's address is
 * swapped in one ordinary edit, so `Strg + Z` brings the original back and
 * the page history still shows it. Lives beside the editor rather than inside
 * the bubble menu, which unmounts as soon as focus leaves the text.
 */
export function useImageEditDialog(editor: Editor): {
  open: (pos: number) => void;
  element: React.ReactNode;
} {
  const t = useTranslations('editor.image.edit');
  const [target, setTarget] = React.useState<Target | null>(null);
  const [state, setState] = React.useState<EditState>(INITIAL);
  const [image, setImage] = React.useState<HTMLImageElement | null>(null);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const hintId = React.useId();

  const open = React.useCallback(
    (pos: number): void => {
      const node = editor.state.doc.nodeAt(pos);
      const attachmentId = attachmentIdOfImage(node?.attrs.src);
      if (node === null || attachmentId === null) return;
      setTarget({ pos, src: node.attrs.src as string, attachmentId });
      setState(INITIAL);
      setImage(null);
      setLoadFailed(false);
      setError(null);
      setPending(false);
    },
    [editor],
  );

  // The preview copy: the same picture the page shows, small enough to redraw
  // on every turn. Same origin, so the canvas stays readable.
  React.useEffect(() => {
    if (target === null) return undefined;
    let cancelled = false;
    const element = new window.Image();
    element.onload = () => {
      if (!cancelled) setImage(element);
    };
    element.onerror = () => {
      if (!cancelled) setLoadFailed(true);
    };
    element.src = `${attachmentDownloadPath(target.attachmentId)}?variant=preview`;
    return () => {
      cancelled = true;
    };
  }, [target]);

  const changed =
    state.rotate !== 0 || state.flipHorizontal || state.flipVertical || !isFull(state.crop);

  const close = (): void => {
    if (pending) return;
    setTarget(null);
  };

  const apply = async (): Promise<void> => {
    if (target === null || !changed) return;
    setPending(true);
    setError(null);
    const body: EditImageRequestInput = {
      rotate: state.rotate,
      flipHorizontal: state.flipHorizontal,
      flipVertical: state.flipVertical,
      crop: isFull(state.crop) ? null : fitCrop(state.crop),
    };
    try {
      const result = await apiRequest<EditImageResponse>(
        `/api/attachments/${target.attachmentId}/edit`,
        { method: 'POST', body },
      );
      // The picture may have moved while the dialog was open; it is found by
      // its address, at its old place first.
      const { doc } = editor.state;
      let at: number | null = null;
      const atOld = doc.nodeAt(target.pos);
      if (atOld?.type.name === 'image' && atOld.attrs.src === target.src) at = target.pos;
      else {
        doc.descendants((node, pos) => {
          if (at !== null) return false;
          if (node.type.name === 'image' && node.attrs.src === target.src) at = pos;
          return at === null;
        });
      }
      if (at === null) {
        setError(t('gone'));
        setPending(false);
        return;
      }
      const node = doc.nodeAt(at);
      const { tr } = editor.state;
      tr.setNodeMarkup(at, undefined, { ...node?.attrs, src: result.embedUrl });
      editor.view.dispatch(tr);
      setPending(false);
      setTarget(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setPending(false);
    }
  };

  const element = (
    <Dialog
      open={target !== null}
      onOpenChange={(next: boolean) => {
        if (!next) close();
      }}
    >
      <DialogContent className="max-w-3xl" data-testid="image-edit-dialog">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap gap-1" role="toolbar" aria-label={t('title')}>
          <Button
            variant="outline"
            size="sm"
            data-testid="image-edit-rotate-left"
            onClick={() => setState((current) => turn(current, false))}
          >
            <RotateCcwIcon /> {t('rotateLeft')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            data-testid="image-edit-rotate-right"
            onClick={() => setState((current) => turn(current, true))}
          >
            <RotateCwIcon /> {t('rotateRight')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            data-testid="image-edit-flip-horizontal"
            onClick={() => setState((current) => mirror(current, true))}
          >
            <FlipHorizontal2Icon /> {t('flipHorizontal')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            data-testid="image-edit-flip-vertical"
            onClick={() => setState((current) => mirror(current, false))}
          >
            <FlipVertical2Icon /> {t('flipVertical')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            data-testid="image-edit-reset-crop"
            disabled={isFull(state.crop)}
            onClick={() => setState((current) => ({ ...current, crop: FULL }))}
          >
            <MaximizeIcon /> {t('resetCrop')}
          </Button>
        </div>

        <CropFrame
          image={image}
          loadFailed={loadFailed}
          state={state}
          hintId={hintId}
          onCrop={(update) => setState((current) => ({ ...current, crop: update(current.crop) }))}
        />

        <p id={hintId} className="text-xs text-muted-foreground">
          {t('cropHint')}
        </p>

        {error === null ? null : (
          <p role="alert" className="text-sm text-destructive" data-testid="image-edit-error">
            {error}
          </p>
        )}

        <DialogFooter>
          <Button variant="ghost" disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            data-testid="image-edit-apply"
            disabled={!changed || pending || image === null}
            onClick={() => void apply()}
          >
            {pending ? t('applying') : t('apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { open, element };
}

const ImageEditContext = React.createContext<((pos: number) => void) | null>(null);

export const ImageEditProvider = ImageEditContext.Provider;

/** Opens the image editor for the picture at `pos`, or `null` outside an editable page. */
export function useOpenImageEdit(): ((pos: number) => void) | null {
  return React.useContext(ImageEditContext);
}
