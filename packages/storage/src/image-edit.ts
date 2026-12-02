import sharp from 'sharp';

/**
 * Crop, turn and mirror a stored picture (issue #311).
 *
 * On the server rather than in a browser canvas, so the original is cut at
 * full resolution (the browser only ever has the 2048-pixel preview), an
 * agent reaches exactly the same operation, and the EXIF orientation a phone
 * wrote is applied by the same libvips the preview uses.
 *
 * The order is the one a person sees: turn clockwise, then mirror, then cut
 * the rectangle out of what is left. libvips applies a mirror before a turn
 * within one pipeline whatever order they are called in, so each step is its
 * own pass over raw pixels; three passes over a 12-megapixel photo cost about
 * a tenth of a second.
 */

export type ImageEditFormat = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/avif';

export interface ImageEditOperations {
  /** Quarter turns clockwise, in degrees. */
  rotate: 0 | 90 | 180 | 270;
  flipHorizontal: boolean;
  flipVertical: boolean;
  /** Fractions of the turned and mirrored picture, or `null` for all of it. */
  crop: { x: number; y: number; width: number; height: number } | null;
}

export interface EditedImage {
  body: Buffer;
  mimeType: ImageEditFormat;
  width: number;
  height: number;
}

export type ImageEditFailure = 'undecodable' | 'animated' | 'unsupported';

export class ImageEditError extends Error {
  constructor(public readonly reason: ImageEditFailure) {
    super(
      reason === 'animated'
        ? 'An animated image cannot be edited without losing its frames'
        : reason === 'unsupported'
          ? 'This image type cannot be edited'
          : 'Image could not be decoded',
    );
    this.name = 'ImageEditError';
  }
}

const FORMATS = new Set<string>(['image/png', 'image/jpeg', 'image/webp', 'image/avif']);

interface RawImage {
  data: Buffer;
  width: number;
  height: number;
  channels: 1 | 2 | 3 | 4;
}

function rawInput(image: RawImage): sharp.Sharp {
  return sharp(image.data, {
    raw: { width: image.width, height: image.height, channels: image.channels },
  });
}

async function toRaw(pipeline: sharp.Sharp): Promise<RawImage> {
  const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

/**
 * The pixel rectangle a fractional crop names. Rounded outwards from the
 * left/top edge and kept at least one pixel, so a crop never comes back empty
 * and never reaches past the picture.
 */
export function cropRectangle(
  crop: NonNullable<ImageEditOperations['crop']>,
  width: number,
  height: number,
): { left: number; top: number; width: number; height: number } {
  const left = Math.min(width - 1, Math.max(0, Math.round(crop.x * width)));
  const top = Math.min(height - 1, Math.max(0, Math.round(crop.y * height)));
  const right = Math.min(width, Math.max(left + 1, Math.round((crop.x + crop.width) * width)));
  const bottom = Math.min(height, Math.max(top + 1, Math.round((crop.y + crop.height) * height)));
  return { left, top, width: right - left, height: bottom - top };
}

function encode(pipeline: sharp.Sharp, mimeType: ImageEditFormat): sharp.Sharp {
  switch (mimeType) {
    case 'image/jpeg':
      return pipeline.jpeg({ quality: 92, mozjpeg: true });
    case 'image/webp':
      return pipeline.webp({ quality: 92 });
    case 'image/avif':
      return pipeline.avif({ quality: 70 });
    case 'image/png':
      return pipeline.png();
  }
}

/**
 * The edited picture in its own format. Throws `ImageEditError` for a type it
 * does not edit, an animation and anything libvips cannot decode; the stored
 * original is never touched either way.
 */
export async function editImage(
  body: Buffer,
  mimeType: string,
  operations: ImageEditOperations,
): Promise<EditedImage> {
  if (!FORMATS.has(mimeType)) throw new ImageEditError('unsupported');
  const format = mimeType as ImageEditFormat;

  let turned: RawImage;
  try {
    const source = sharp(body, { failOn: 'error' });
    const metadata = await source.metadata();
    if (metadata.pages !== undefined && metadata.pages > 1) {
      throw new ImageEditError('animated');
    }
    // The EXIF orientation first: the picture a person turns is the one they
    // see, and the tag is dropped on encoding.
    turned = await toRaw(source.autoOrient().rotate(operations.rotate));
  } catch (error) {
    if (error instanceof ImageEditError) throw error;
    throw new ImageEditError('undecodable');
  }

  let mirrored = turned;
  if (operations.flipHorizontal || operations.flipVertical) {
    mirrored = await toRaw(
      rawInput(turned).flop(operations.flipHorizontal).flip(operations.flipVertical),
    );
  }

  let output = rawInput(mirrored);
  let width = mirrored.width;
  let height = mirrored.height;
  if (operations.crop !== null) {
    const rectangle = cropRectangle(operations.crop, mirrored.width, mirrored.height);
    output = output.extract(rectangle);
    width = rectangle.width;
    height = rectangle.height;
  }

  const encoded = await encode(output, format).toBuffer();
  return { body: encoded, mimeType: format, width, height };
}
